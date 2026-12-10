// Lazy-loaded Wasm32-WASI sidecar bridge for Binaryen (`wasm-opt.wasm`)
// and SPIRV-Tools (`spirv-opt.wasm`) in the Tess Playground.

const decoder = new TextDecoder("utf-8");

const WASM_OPT_LEVELS = Object.freeze({
  none: 0,
  O1: 1,
  O2: 2,
  O3: 3,
  Os: 4,
  Oz: 5,
});

const SPIRV_OPT_LEVELS = Object.freeze({
  none: 0,
  O: 1,
  Os: 2,
});

function createMinimalWasi(getMemory) {
  let stderrBuf = "";
  const wasi = {
    args_get: () => 0,
    args_sizes_get: (argcPtr, argvBufSizePtr) => {
      const view = new DataView(getMemory().buffer);
      view.setUint32(argcPtr >>> 0, 0, true);
      view.setUint32(argvBufSizePtr >>> 0, 0, true);
      return 0;
    },
    environ_get: () => 0,
    environ_sizes_get: (countPtr, bufSizePtr) => {
      const view = new DataView(getMemory().buffer);
      view.setUint32(countPtr >>> 0, 0, true);
      view.setUint32(bufSizePtr >>> 0, 0, true);
      return 0;
    },
    clock_res_get: (_id, outPtr) => {
      const view = new DataView(getMemory().buffer);
      view.setBigUint64(outPtr >>> 0, 1000n, true);
      return 0;
    },
    clock_time_get: (_id, _precision, outPtr) => {
      const view = new DataView(getMemory().buffer);
      view.setBigUint64(outPtr >>> 0, BigInt(Date.now()) * 1000000n, true);
      return 0;
    },
    fd_close: () => 0,
    fd_fdstat_get: (_fd, bufPtr) => {
      const u8 = new Uint8Array(getMemory().buffer, bufPtr >>> 0, 24);
      u8.fill(0);
      return 0;
    },
    fd_fdstat_set_flags: () => 0,
    fd_prestat_get: () => 8, // EBADF
    fd_prestat_dir_name: () => 8,
    fd_read: () => 0,
    fd_seek: () => 0,
    fd_write: (fd, iovsPtr, iovsLen, nwrittenPtr) => {
      const mem = getMemory();
      const view = new DataView(mem.buffer);
      const u8 = new Uint8Array(mem.buffer);
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32((iovsPtr >>> 0) + i * 8, true);
        const len = view.getUint32((iovsPtr >>> 0) + i * 8 + 4, true);
        total += len;
        if (fd === 2 && len > 0) {
          stderrBuf += decoder.decode(u8.subarray(ptr, ptr + len));
        }
      }
      view.setUint32(nwrittenPtr >>> 0, total, true);
      return 0;
    },
    path_open: () => 44, // ENOENT
    poll_oneoff: () => 0,
    proc_exit: (code) => {
      throw new Error(`WASI proc_exit(${code})${stderrBuf ? `: ${stderrBuf.trim()}` : ""}`);
    },
    random_get: (bufPtr, bufLen) => {
      const u8 = new Uint8Array(getMemory().buffer, bufPtr >>> 0, bufLen >>> 0);
      if (globalThis.crypto?.getRandomValues) {
        globalThis.crypto.getRandomValues(u8);
      } else {
        for (let i = 0; i < u8.length; i++) u8[i] = (Math.random() * 256) | 0;
      }
      return 0;
    },
    sched_yield: () => 0,
  };
  return {
    imports: { wasi_snapshot_preview1: wasi },
    drainStderr: () => {
      const s = stderrBuf;
      stderrBuf = "";
      return s;
    },
  };
}

class SidecarRunner {
  constructor(instance, drainStderr) {
    this.instance = instance;
    this.exports = instance.exports;
    this.drainStderr = drainStderr;
  }

  static async load(urlOrBytes) {
    let bytes;
    if (urlOrBytes instanceof Uint8Array || urlOrBytes instanceof ArrayBuffer) {
      bytes = urlOrBytes instanceof Uint8Array ? urlOrBytes : new Uint8Array(urlOrBytes);
    } else {
      const resp = await fetch(urlOrBytes);
      if (!resp.ok) {
        throw new Error(`Failed to fetch ${urlOrBytes}: ${resp.status} ${resp.statusText}`);
      }
      bytes = new Uint8Array(await resp.arrayBuffer());
    }
    let inst = null;
    const { imports, drainStderr } = createMinimalWasi(() => inst.exports.memory);
    const res = await WebAssembly.instantiate(bytes, imports);
    inst = res.instance;
    if (typeof inst.exports._initialize === "function") {
      inst.exports._initialize();
    }
    return new SidecarRunner(inst, drainStderr);
  }

  run(fnName, inputBytes, levelCode) {
    const { exports } = this;
    const len = inputBytes.length;
    const ptr = len > 0 ? exports.opt_alloc(len) >>> 0 : 0;
    if (len > 0 && ptr === 0) {
      return { ok: false, bytes: inputBytes, error: "opt_alloc failed (out of memory)" };
    }
    try {
      if (len > 0) {
        new Uint8Array(exports.memory.buffer, ptr, len).set(inputBytes);
      }
      this.drainStderr();
      const status = exports[fnName](ptr, len, levelCode | 0) >>> 0;
      if (status === 0) {
        const outPtr = exports.opt_result_ptr() >>> 0;
        const outLen = exports.opt_result_len() >>> 0;
        const outBytes =
          outPtr && outLen
            ? new Uint8Array(exports.memory.buffer, outPtr, outLen).slice()
            : new Uint8Array(0);
        exports.opt_reset();
        return { ok: true, bytes: outBytes, error: "" };
      }
      const errPtr = exports.opt_error_ptr() >>> 0;
      const errLen = exports.opt_error_len() >>> 0;
      const errText =
        errPtr && errLen
          ? decoder.decode(new Uint8Array(exports.memory.buffer, errPtr, errLen))
          : this.drainStderr().trim() || `${fnName} failed`;
      exports.opt_reset();
      return { ok: false, bytes: inputBytes, error: errText };
    } catch (err) {
      try {
        exports.opt_reset();
      } catch {}
      return { ok: false, bytes: inputBytes, error: err?.message || String(err) };
    } finally {
      if (len > 0) {
        exports.opt_free(ptr, len);
      }
    }
  }
}

export class OptBridge {
  constructor({ wasmOptSource = "./wasm-opt.wasm", spirvOptSource = "./spirv-opt.wasm" } = {}) {
    this.wasmOptSource = wasmOptSource;
    this.spirvOptSource = spirvOptSource;
    this._wasmOptPromise = null;
    this._spirvOptPromise = null;
  }

  async _ensureWasmOpt() {
    if (!this._wasmOptPromise) {
      this._wasmOptPromise = SidecarRunner.load(this.wasmOptSource).catch((err) => {
        this._wasmOptPromise = null;
        throw err;
      });
    }
    return this._wasmOptPromise;
  }

  async _ensureSpirvOpt() {
    if (!this._spirvOptPromise) {
      this._spirvOptPromise = SidecarRunner.load(this.spirvOptSource).catch((err) => {
        this._spirvOptPromise = null;
        throw err;
      });
    }
    return this._spirvOptPromise;
  }

  async wasmOpt(wasmBytes, level = "O2") {
    const code = WASM_OPT_LEVELS[level] ?? 0;
    if (code === 0) return { ok: true, bytes: wasmBytes, error: "" };
    try {
      const runner = await this._ensureWasmOpt();
      return runner.run("wasm_opt_run", wasmBytes, code);
    } catch (err) {
      return { ok: false, bytes: wasmBytes, error: err?.message || String(err) };
    }
  }

  async spirvOpt(spvBytes, level = "O") {
    const code = SPIRV_OPT_LEVELS[level] ?? 0;
    if (code === 0) return { ok: true, bytes: spvBytes, error: "" };
    try {
      const runner = await this._ensureSpirvOpt();
      return runner.run("spirv_opt_run", spvBytes, code);
    } catch (err) {
      return { ok: false, bytes: spvBytes, error: err?.message || String(err) };
    }
  }
}
