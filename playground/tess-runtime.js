// browser & Node compatible runtime wrapper for:
// the Tess compiler compiled to wasm32-freestanding (`tess.wasm`)
// executing compiled Tess Wasm32 modules with default host shims (`tess_rt/*`, `env/console_log`)

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export const DumpStage = Object.freeze({
  tokens: 0,
  cst: 1,
  ast: 2,
  core: 3,
  mir: 4,
  spv: 5,
  abi: 6,
});

const SLOT_WASM = 0;
const SLOT_TEXT = 1;
const SLOT_DIAG = 2;
const SLOT_META = 3;

export class TessCompiler {
  constructor(instance) {
    this.instance = instance;
    this.exports = instance.exports;
  }

  static async load(urlOrBytes = "./tess.wasm") {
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
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const compiler = new TessCompiler(instance);
    compiler.binarySize = bytes.byteLength;
    return compiler;
  }

  _readSlotBytes(slot) {
    const ptr = this.exports.tess_result_ptr(slot) >>> 0;
    const len = this.exports.tess_result_len(slot) >>> 0;
    if (!ptr || !len) return new Uint8Array(0);
    // copy out of compiler linear memory so subsequent calls don't invalidate it
    return new Uint8Array(this.exports.memory.buffer, ptr, len).slice();
  }

  _readSlotText(slot) {
    const bytes = this._readSlotBytes(slot);
    return bytes.length ? decoder.decode(bytes) : "";
  }

  _withInput(source, fn) {
    const encoded = encoder.encode(source);
    const len = encoded.length;
    const ptr = len > 0 ? this.exports.tess_alloc(len) >>> 0 : 0;
    if (len > 0 && ptr === 0) {
      throw new Error("tess_alloc failed (out of memory)");
    }
    try {
      if (len > 0) {
        new Uint8Array(this.exports.memory.buffer, ptr, len).set(encoded);
      }
      return fn(ptr, len);
    } finally {
      if (len > 0) {
        this.exports.tess_free(ptr, len);
      }
    }
  }

  compile(source, options = {}) {
    let flags = 0;
    if (options.verifyMir === false) flags |= 1 << 0;
    if (options.exportTags === false) flags |= 1 << 1;
    if (options.frontendOnly === true) flags |= 1 << 2;
    if (options.unchecked === true) flags |= 1 << 3;
    if (options.mirOpt === "basic") flags |= 1 << 4;
    if (options.mirOpt === "full") flags |= 1 << 5;
    if (options.optimizeEmitter === true) flags |= 1 << 6;
    if (options.target === "spirv32") flags |= 1 << 7;

    const t0 = performance.now();
    const status = this._withInput(source, (ptr, len) =>
      this.exports.tess_compile(ptr, len, flags) >>> 0
    );
    const compileMs = performance.now() - t0;

    const wasmBytes = this._readSlotBytes(SLOT_WASM);
    const spvText = this._readSlotText(SLOT_TEXT);
    const diagnosticsText = this._readSlotText(SLOT_DIAG);
    const metaRaw = this._readSlotText(SLOT_META);
    this.exports.tess_reset();

    let meta = { ok: status === 0, stage: status === 0 ? "ok" : "error", diagnostics: [] };
    if (metaRaw) {
      try {
        meta = JSON.parse(metaRaw);
      } catch (e) {
        meta.parseError = String(e);
      }
    }

    return {
      ok: status === 0,
      status,
      compileMs,
      wasmBytes,
      spvText,
      diagnosticsText,
      meta,
    };
  }

  dump(source, stageName, options = {}) {
    const stageId = typeof stageName === "number" ? stageName : DumpStage[stageName];
    if (stageId === undefined) {
      throw new Error(`Unknown dump stage: ${stageName}`);
    }
    let flags = 0;
    if (options.showTrivia) flags |= 1 << 0;
    if (options.showOrigin) flags |= 1 << 1;
    if (options.mirOpt === "basic") flags |= 1 << 2;
    if (options.mirOpt === "full") flags |= 1 << 3;

    const t0 = performance.now();
    const status = this._withInput(source, (ptr, len) =>
      this.exports.tess_dump(ptr, len, stageId, flags) >>> 0
    );
    const dumpMs = performance.now() - t0;

    const text = this._readSlotText(SLOT_TEXT);
    const diagnosticsText = this._readSlotText(SLOT_DIAG);
    const metaRaw = this._readSlotText(SLOT_META);
    this.exports.tess_reset();

    let meta = { ok: status === 0, stage: String(stageName), diagnostics: [] };
    if (metaRaw) {
      try {
        meta = JSON.parse(metaRaw);
      } catch (e) {
        meta.parseError = String(e);
      }
    }

    return {
      ok: status === 0,
      status,
      dumpMs,
      text,
      diagnosticsText,
      meta,
    };
  }

  hover(source, line, character) {
    if (typeof this.exports.tess_hover !== "function") return null;
    const status = this._withInput(source, (ptr, len) =>
      this.exports.tess_hover(ptr, len, line >>> 0, character >>> 0) >>> 0
    );
    const metaRaw = this._readSlotText(SLOT_META);
    this.exports.tess_reset();
    if (status !== 0 || !metaRaw) return null;
    try {
      const parsed = JSON.parse(metaRaw);
      return parsed && typeof parsed.markdown === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  disassembleSpv(spvBytes) {
    if (typeof this.exports.tess_disasm_spv !== "function" || !spvBytes || spvBytes.length === 0) {
      return "";
    }
    const len = spvBytes.length;
    const ptr = this.exports.tess_alloc(len) >>> 0;
    if (!ptr) return "";
    try {
      new Uint8Array(this.exports.memory.buffer, ptr, len).set(spvBytes);
      const status = this.exports.tess_disasm_spv(ptr, len) >>> 0;
      const text = status === 0 ? this._readSlotText(SLOT_TEXT) : "";
      this.exports.tess_reset();
      return text;
    } finally {
      this.exports.tess_free(ptr, len);
    }
  }
}

function ensureMemorySize(mem, minBytes) {
  const curBytes = mem.buffer.byteLength;
  if (minBytes <= curBytes) return new Uint8Array(mem.buffer);
  const deltaPages = Math.ceil((minBytes - curBytes) / 65536);
  mem.grow(deltaPages);
  return new Uint8Array(mem.buffer);
}

function formatScalar(val, typeDesc) {
  if (!typeDesc) return String(val);
  switch (typeDesc.kind) {
    case "bool":
      return val !== 0 && val !== 0n ? "true" : "false";
    case "int":
      if (typeDesc.bits <= 32) {
        const n = Number(val);
        return typeDesc.signed ? String(n | 0) : String(n >>> 0);
      } else {
        const b = typeof val === "bigint" ? val : BigInt(val);
        return typeDesc.signed ? b.toString() : BigInt.asUintN(64, b).toString();
      }
    case "float":
      return String(val);
    case "ptr":
      return `0x${(Number(val) >>> 0).toString(16)}`;
    default:
      return String(val);
  }
}

function parseScalarArg(raw, typeDesc) {
  const s = String(raw ?? "").trim();
  if (!typeDesc) return Number(s) | 0;
  switch (typeDesc.kind) {
    case "bool":
      if (s === "true" || s === "1") return 1;
      if (s === "false" || s === "0") return 0;
      throw new Error(`invalid bool '${s}'`);
    case "int":
      if (typeDesc.bits <= 32) {
        const n = Number(s);
        if (!Number.isInteger(n)) throw new Error(`invalid integer '${s}'`);
        return typeDesc.signed ? (n | 0) : (n >>> 0);
      } else {
        const b = BigInt(s);
        return typeDesc.signed ? BigInt.asIntN(64, b) : BigInt.asUintN(64, b);
      }
    case "float": {
      const f = Number(s);
      if (Number.isNaN(f) && s !== "NaN") throw new Error(`invalid float '${s}'`);
      return f;
    }
    case "ptr": {
      const n = Number(s);
      if (!Number.isInteger(n) || n < 0) throw new Error(`invalid pointer '${s}'`);
      return n >>> 0;
    }
    default:
      throw new Error(`unsupported parameter type '${typeDesc.kind}'`);
  }
}

class HostAssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = "HostAssertionError";
  }
}

/**
 * Instantiates and executes a compiled Tess Wasm32 binary in the browser/Node
 * WebAssembly engine with default host shims matching `src/driver/host_runtime.tess`.
 */
export async function runTessWasm(wasmBytes, meta, options = {}) {
  let stdoutBuf = "";
  let stderrBuf = "";
  const formatOut = (buf) => (buf.endsWith("\n") ? buf.slice(0, -1) : buf);

  const exportsList = meta?.exports ?? [];
  const entryName =
    options.entryName ??
    (exportsList.find((e) => e.isEntry)?.name ??
      exportsList.find((e) => e.name === "main")?.name ??
      exportsList[0]?.name);

  if (!entryName) {
    return {
      ok: false,
      stdout: "",
      stderr: "No exported entry function found in module.",
      resultFormatted: null,
      runMs: 0,
    };
  }

  const entryInfo = exportsList.find((e) => e.name === entryName);
  if (entryInfo?.hasSret) {
    return {
      ok: false,
      stdout: "",
      stderr: `Entry function '${entryName}' returns a large aggregate (indirect sret), which is not supported by the playground runner.`,
      resultFormatted: null,
      runMs: 0,
    };
  }

  let parsedArgs = [];
  if (entryInfo && entryInfo.params.length > 0) {
    const rawArgs = options.entryArgs ?? [];
    for (let i = 0; i < entryInfo.params.length; i++) {
      const p = entryInfo.params[i];
      if (p.repr !== "scalar") {
        return {
          ok: false,
          stdout: "",
          stderr: `Non-scalar entry parameter #${i + 1} (${p.repr}) cannot be passed from the playground UI.`,
          resultFormatted: null,
          runMs: 0,
        };
      }
      const raw = rawArgs[i] ?? "0";
      try {
        parsedArgs.push(parseScalarArg(raw, p.type));
      } catch (e) {
        return {
          ok: false,
          stdout: "",
          stderr: `Invalid argument #${i + 1}: ${e.message}`,
          resultFormatted: null,
          runMs: 0,
        };
      }
    }
  }

  let inst = null;
  let heapCursor = 0;
  let vmemCursor = 4096;

  function getMemory(exportName = "memory") {
    const m = inst?.exports?.[exportName];
    if (!(m instanceof WebAssembly.Memory)) {
      throw new Error(`Exported memory '${exportName}' not found`);
    }
    return m;
  }

  function ensureHeap() {
    if (heapCursor !== 0) return;
    const hb = inst?.exports?.__heap_base;
    if (hb instanceof WebAssembly.Global) {
      heapCursor = Number(hb.value) >>> 0;
    } else if (typeof hb === "number") {
      heapCursor = hb >>> 0;
    } else {
      heapCursor = 80 * 1024;
    }
  }

  function bumpAlloc(len) {
    ensureHeap();
    const ptr = (heapCursor + 7) & ~7;
    const end = ptr + (len >>> 0);
    const mem = getMemory("memory");
    const u8 = ensureMemorySize(mem, end);
    heapCursor = end;
    return { ptr, u8 };
  }

  // build importObject matching `meta.imports`
  const importObject = {};
  const setImport = (mod, sym, fn) => {
    if (!importObject[mod]) importObject[mod] = {};
    importObject[mod][sym] = fn;
  };

  for (const imp of meta?.imports ?? []) {
    switch (imp.handler) {
      case "console_log":
        setImport(imp.module, imp.symbol, (dataPtr, dataLen) => {
          const mem = getMemory(imp.memExport || "memory");
          const text = decoder.decode(new Uint8Array(mem.buffer, dataPtr >>> 0, dataLen >>> 0));
          stdoutBuf += text + "\n";
        });
        break;

      case "stdout_write":
        setImport(imp.module, imp.symbol, (dataPtr, dataLen) => {
          const mem = getMemory(imp.memExport || "memory");
          const text = decoder.decode(new Uint8Array(mem.buffer, dataPtr >>> 0, dataLen >>> 0));
          stdoutBuf += text;
        });
        break;

      case "stderr_write":
        setImport(imp.module, imp.symbol, (dataPtr, dataLen) => {
          const mem = getMemory(imp.memExport || "memory");
          const text = decoder.decode(new Uint8Array(mem.buffer, dataPtr >>> 0, dataLen >>> 0));
          stderrBuf += text;
        });
        break;

      case "vmem_map":
        setImport(imp.module, imp.symbol, (sz) => {
          const size = Math.max(sz >>> 0, 4096);
          const ptr = (vmemCursor + 4095) & ~4095;
          const end = ptr + size;
          const mem = getMemory(imp.memExport || "memory");
          ensureMemorySize(mem, end);
          if (inst) {
            for (const v of Object.values(inst.exports)) {
              if (v instanceof WebAssembly.Memory && v !== mem) {
                ensureMemorySize(v, end);
              }
            }
          }
          vmemCursor = end;
          return ptr | 0;
        });
        break;

      case "vmem_unmap":
        setImport(imp.module, imp.symbol, () => {});
        break;

      case "vmem_protect":
        setImport(imp.module, imp.symbol, () => 0);
        break;

      case "clock_now":
        setImport(imp.module, imp.symbol, () => {
          return BigInt(Math.round(performance.now() * 1_000_000));
        });
        break;

      case "clock_wall_ns":
        setImport(imp.module, imp.symbol, () => {
          return BigInt(Date.now()) * 1_000_000n;
        });
        break;

      case "sleep_ms":
        setImport(imp.module, imp.symbol, () => {});
        break;

      case "isatty":
      case "host_os":
      case "host_arch":
        setImport(imp.module, imp.symbol, () => 0);
        break;

      case "args_count":
        setImport(imp.module, imp.symbol, () => {
          return (options.entryArgs ? options.entryArgs.length : 0) | 0;
        });
        break;

      case "args_get":
        setImport(imp.module, imp.symbol, (idx, outLenPtr) => {
          const args = options.entryArgs ?? [];
          const i = idx >>> 0;
          const lenAddr = outLenPtr >>> 0;
          if (i >= args.length) {
            const mem = getMemory("memory");
            if (lenAddr) new DataView(mem.buffer).setUint32(lenAddr, 0, true);
            return 0;
          }
          const bytes = encoder.encode(String(args[i]));
          const { ptr, u8 } = bumpAlloc(bytes.length);
          u8.set(bytes, ptr);
          if (lenAddr) new DataView(u8.buffer).setUint32(lenAddr, bytes.length, true);
          return ptr | 0;
        });
        break;

      case "argv0":
        setImport(imp.module, imp.symbol, (outLenPtr) => {
          const lenAddr = outLenPtr >>> 0;
          const mem = getMemory("memory");
          if (lenAddr) new DataView(mem.buffer).setUint32(lenAddr, 0, true);
          return 0;
        });
        break;

      case "stdin_read":
        setImport(imp.module, imp.symbol, (dstPtr, dstLen) => {
          const text = options.stdinText ?? "";
          if (!text || (dstLen >>> 0) === 0) return 0;
          const bytes = encoder.encode(text);
          const n = Math.min(bytes.length, dstLen >>> 0);
          const mem = getMemory("memory");
          new Uint8Array(mem.buffer, dstPtr >>> 0, n).set(bytes.subarray(0, n));
          return n | 0;
        });
        break;

      case "exit":
        setImport(imp.module, imp.symbol, (code) => {
          throw new HostAssertionError(`program exited with status ${code | 0}`);
        });
        break;

      case "env_get":
      case "fs_read_file":
      case "fs_write_file":
      case "fs_stat":
      case "fs_open_read":
      case "fs_open_write":
      case "fs_rename":
      case "fs_remove":
      case "fs_mkdir":
      case "fs_cwd":
      case "fs_realpath":
      case "fs_list_dir":
      case "proc_run":
      case "proc_run_capture":
        setImport(imp.module, imp.symbol, () => 2);
        break;

      case "fs_read":
      case "fs_write":
        setImport(imp.module, imp.symbol, () => 1);
        break;

      case "fs_close":
        setImport(imp.module, imp.symbol, () => {});
        break;

      default:
        setImport(imp.module, imp.symbol, () => {
          throw new Error(`Unsupported external import "${imp.module}"/"${imp.symbol}"`);
        });
        break;
    }
  }

  let module;
  try {
    module = await WebAssembly.compile(wasmBytes);
    inst = await WebAssembly.instantiate(module, importObject);
  } catch (e) {
    if (wasmUsesStackSwitching(wasmBytes)) {
      return {
        ok: false,
        wasmfxUnsupported: true,
        stdout: formatOut(stdoutBuf),
        stderr:
          "This program uses suspending algebraic effects (`/ctrl/Cont`), which compile to WebAssembly Stack Switching (WasmFX).\n\n" +
          "Your browser's WebAssembly engine rejected the WasmFX opcodes because Stack Switching is still experimental and disabled by default.\n\n" +
          "To run this example in Chrome / Chromium today, launch with:\n" +
          "  google-chrome --js-flags=\"--wasm-wasmfx\"\n\n" +
          "Tip: Tail-resumptive `effect`s and aborting `/ctrl/Unwind` effects work in stock browsers with no flags, and you can still inspect the compiled WAT, MIR, and Core IR in the tabs above.\n\n" +
          `Engine message: ${e.message || e}`,
        resultFormatted: null,
        runMs: 0,
      };
    }
    return {
      ok: false,
      stdout: formatOut(stdoutBuf),
      stderr: `WebAssembly instantiation error: ${e.message || e}`,
      resultFormatted: null,
      runMs: 0,
    };
  }

  // apply optional exported global overrides
  const globalOverrides = options.globalOverrides ?? {};
  for (const g of meta?.globals ?? []) {
    if (g.mutable && Object.prototype.hasOwnProperty.call(globalOverrides, g.name)) {
      const raw = globalOverrides[g.name];
      if (raw !== "" && raw !== null && raw !== undefined) {
        const expGlobal = inst.exports[g.name];
        if (expGlobal instanceof WebAssembly.Global) {
          try {
            expGlobal.value = parseScalarArg(raw, g.type);
          } catch (e) {
            return {
              ok: false,
              stdout: "",
              stderr: `Invalid global value for '${g.name}': ${e.message}`,
              resultFormatted: null,
              runMs: 0,
            };
          }
        }
      }
    }
  }

  const entryFn = inst.exports[entryName];
  if (typeof entryFn !== "function") {
    return {
      ok: false,
      stdout: "",
      stderr: `Export '${entryName}' is not a callable function.`,
      resultFormatted: null,
      runMs: 0,
    };
  }

  const t0 = performance.now();
  try {
    const rawResult = entryFn(...parsedArgs);
    const runMs = performance.now() - t0;

    let resultFormatted = null;
    const resDesc = entryInfo?.result;
    if (resDesc && resDesc.repr !== "void" && resDesc.repr !== "indirect_mem" && rawResult !== undefined) {
      if (resDesc.repr === "pair" && Array.isArray(rawResult) && resDesc.type?.isByteSlice) {
        const mem = getMemory("memory");
        const ptr = rawResult[0] >>> 0;
        const len = rawResult[1] >>> 0;
        resultFormatted = JSON.stringify(decoder.decode(new Uint8Array(mem.buffer, ptr, len)));
      } else if (Array.isArray(rawResult)) {
        resultFormatted = `(${rawResult.map(String).join(", ")})`;
      } else {
        resultFormatted = formatScalar(rawResult, resDesc.type);
      }
    }

    return {
      ok: true,
      stdout: formatOut(stdoutBuf),
      stderr: formatOut(stderrBuf),
      result: rawResult,
      resultFormatted,
      runMs,
    };
  } catch (err) {
    const runMs = performance.now() - t0;

    if (err instanceof HostAssertionError) {
      return {
        ok: false,
        stdout: formatOut(stdoutBuf),
        stderr: err.message,
        resultFormatted: null,
        runMs,
      };
    }

    // decode Wasm EH uncaught exception via exported __tag_* tags
    if (typeof WebAssembly.Exception === "function" && err instanceof WebAssembly.Exception) {
      let decoded = null;
      for (const t of meta?.tags ?? []) {
        const wtag = inst.exports[t.exportName];
        if (wtag instanceof WebAssembly.Tag && err.is(wtag)) {
          if (t.isErrorString) {
            try {
              const ptr = err.getArg(wtag, 0) >>> 0;
              const len = err.getArg(wtag, 1) >>> 0;
              const mem = getMemory("memory");
              const msg = decoder.decode(new Uint8Array(mem.buffer, ptr, len));
              decoded = `uncaught ${t.displayName}: ${msg}`;
            } catch {
              decoded = `uncaught effect '${t.displayName}'`;
            }
          } else {
            const payload = [];
            for (let i = 0; i < 8; i++) {
              try {
                payload.push(String(err.getArg(wtag, i)));
              } catch {
                break;
              }
            }
            decoded = payload.length
              ? `uncaught effect '${t.displayName}' with payload (${payload.join(", ")})`
              : `uncaught effect '${t.displayName}'`;
          }
          break;
        }
      }
      return {
        ok: false,
        stdout: formatOut(stdoutBuf),
        stderr: decoded ?? "uncaught WebAssembly exception",
        resultFormatted: null,
        runMs,
      };
    }

    return {
      ok: false,
      stdout: formatOut(stdoutBuf),
      stderr: `Runtime error / trap: ${err?.message || String(err)}`,
      resultFormatted: null,
      runMs,
    };
  }
}

const SECTION_NAMES = {
  0: "Custom",
  1: "Type",
  2: "Import",
  3: "Function",
  4: "Table",
  5: "Memory",
  6: "Global",
  7: "Export",
  8: "Start",
  9: "Element",
  10: "Code",
  11: "Data",
  12: "DataCount",
  13: "Tag (EH)",
};

function readUleb(bytes, pos) {
  let result = 0;
  let shift = 0;
  while (pos < bytes.length) {
    const b = bytes[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [result >>> 0, pos];
}

function skipValType(bytes, pos) {
  const b = bytes[pos++];
  if (b === 0x63 || b === 0x64) {
    // (ref null <heaptype>) / (ref <heaptype>) — skip s33 LEB128 heaptype
    while (pos < bytes.length && (bytes[pos++] & 0x80) !== 0) {}
  }
  return pos;
}

/**
 * Checks whether a Wasm binary defines any WasmFX continuation type (`0x5d`) in Section 1.
 */
export function wasmUsesStackSwitching(bytes) {
  if (!bytes || bytes.length < 8) return false;
  let pos = 8;
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size;
    [size, pos] = readUleb(bytes, pos);
    const end = pos + size;
    if (id === 1) {
      let count;
      [count, pos] = readUleb(bytes, pos);
      for (let i = 0; i < count && pos < end; i++) {
        const form = bytes[pos++];
        if (form === 0x5d) return true;
        if (form === 0x60) {
          let np, nr;
          [np, pos] = readUleb(bytes, pos);
          for (let j = 0; j < np && pos < end; j++) pos = skipValType(bytes, pos);
          [nr, pos] = readUleb(bytes, pos);
          for (let j = 0; j < nr && pos < end; j++) pos = skipValType(bytes, pos);
        } else {
          return false;
        }
      }
      return false;
    }
    pos = end;
  }
  return false;
}

/**
 * Formats a concise header/section breakdown + hex dump of an emitted Wasm32 or SPIR-V binary.
 */
export function formatWasmInspection(bytes, meta) {
  if (!bytes || bytes.length < 8) return "(no binary emitted)";
  const isSpirv =
    meta?.target === "spirv32" ||
    (bytes.length >= 20 &&
      bytes[0] === 0x03 &&
      bytes[1] === 0x02 &&
      bytes[2] === 0x23 &&
      bytes[3] === 0x07);

  if (isSpirv) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    const major = (version >>> 16) & 0xff;
    const minor = (version >>> 8) & 0xff;
    const generator = view.getUint32(8, true);
    const bound = view.getUint32(12, true);
    const lines = [];
    lines.push(`;; SPIR-V binary — ${bytes.length} bytes (${Math.floor(bytes.length / 4)} words)`);
    lines.push(
      `;; magic: 0x${magic.toString(16).padStart(8, "0")}  Version: ${major}.${minor}  ID Bound: ${bound}  Generator: 0x${generator.toString(16).padStart(8, "0")}`
    );

    if (meta?.shaders?.length) {
      lines.push("");
      lines.push("Shader Entry Points:");
      for (const s of meta.shaders) {
        const wg = s.workgroupSize ? `  @workgroup_size(${s.workgroupSize.join(", ")})` : "";
        lines.push(`  [${s.stage}] ${s.name}${wg}`);
      }
    }

    lines.push("");
    lines.push("Hex Dump:");
    const maxShow = Math.min(bytes.length, 4096);
    for (let off = 0; off < maxShow; off += 16) {
      const slice = bytes.slice(off, Math.min(off + 16, maxShow));
      const hex = Array.from(slice)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(" ")
        .padEnd(47, " ");
      const ascii = Array.from(slice)
        .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."))
        .join("");
      lines.push(`  ${off.toString(16).padStart(6, "0")}  ${hex}  |${ascii}|`);
    }
    if (bytes.length > maxShow) {
      lines.push(`  ... (${bytes.length - maxShow} more bytes omitted — use ↓ .spv to download)`);
    }
    return lines.join("\n");
  }

  const lines = [];
  lines.push(`;; webAssembly binary — ${bytes.length} bytes`);
  lines.push(`;; magic: ${Array.from(bytes.slice(0, 4)).map((b) => b.toString(16).padStart(2, "0")).join(" ")}  Version: ${bytes[4]}`);
  lines.push("");
  lines.push("Sections:");

  let pos = 8;
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size;
    [size, pos] = readUleb(bytes, pos);
    const name = SECTION_NAMES[id] ?? `Section(${id})`;
    lines.push(`  [${String(id).padStart(2, " ")}] ${name.padEnd(12, " ")} ${String(size).padStart(6, " ")} bytes`);
    pos += size;
  }

  if (meta?.exports?.length) {
    lines.push("");
    lines.push("Exported Functions:");
    for (const e of meta.exports) {
      const params = e.params.map((p) => `${p.type.kind}${p.type.bits || ""}`).join(", ");
      const res = e.result.repr === "void" ? "()" : `${e.result.type.kind}${e.result.type.bits || ""}`;
      lines.push(`  ${e.name}(${params}) -> ${res}${e.isEntry ? "  [entry]" : ""}`);
    }
  }

  if (meta?.imports?.length) {
    lines.push("");
    lines.push("Host Imports:");
    for (const imp of meta.imports) {
      lines.push(`  "${imp.module}"/"${imp.symbol}"  [${imp.handler}]`);
    }
  }

  lines.push("");
  lines.push("Hex Dump:");
  const maxShow = Math.min(bytes.length, 4096);
  for (let off = 0; off < maxShow; off += 16) {
    const slice = bytes.slice(off, Math.min(off + 16, maxShow));
    const hex = Array.from(slice)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ")
      .padEnd(47, " ");
    const ascii = Array.from(slice)
      .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."))
      .join("");
    lines.push(`  ${off.toString(16).padStart(6, "0")}  ${hex}  |${ascii}|`);
  }
  if (bytes.length > maxShow) {
    lines.push(`  ... (${bytes.length - maxShow} more bytes omitted — use ↓ .wasm to download)`);
  }

  return lines.join("\n");
}
