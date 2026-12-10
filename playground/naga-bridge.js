// Browser & Node compatible wrapper around `naga.wasm` (SPIR-V -> WGSL / GLSL ES 300).

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export const StageCode = Object.freeze({
  vertex: 0,
  fragment: 1,
  compute: 2,
});

export class NagaBridge {
  constructor(instance) {
    this.instance = instance;
    this.exports = instance.exports;
  }

  static async load(urlOrBytes = "./naga.wasm") {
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
    return new NagaBridge(instance);
  }

  _readBuf(ptrFn, lenFn) {
    const ptr = ptrFn() >>> 0;
    const len = lenFn() >>> 0;
    if (!ptr || !len) return "";
    return decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len).slice());
  }

  _withBytes(bytes, fn) {
    const len = bytes.length;
    const ptr = len > 0 ? this.exports.naga_alloc(len) >>> 0 : 0;
    if (len > 0 && ptr === 0) throw new Error("naga_alloc failed");
    try {
      if (len > 0) {
        new Uint8Array(this.exports.memory.buffer, ptr, len).set(bytes);
      }
      return fn(ptr, len);
    } finally {
      if (len > 0) this.exports.naga_free(ptr, len);
    }
  }

  spvToWgsl(spvBytes) {
    const status = this._withBytes(spvBytes, (ptr, len) =>
      this.exports.naga_spv_to_wgsl(ptr, len) >>> 0
    );
    if (status === 0) {
      return { ok: true, wgsl: this._readBuf(this.exports.naga_result_ptr, this.exports.naga_result_len), error: "" };
    }
    return { ok: false, wgsl: "", error: this._readBuf(this.exports.naga_error_ptr, this.exports.naga_error_len) };
  }

  spvToGlsl(spvBytes, stageName, entryName) {
    const stageCode = typeof stageName === "number" ? stageName : StageCode[stageName];
    if (stageCode === undefined) {
      return { ok: false, glsl: "", error: `Unknown shader stage: ${stageName}` };
    }
    const entryBytes = encoder.encode(entryName || "main");
    const status = this._withBytes(spvBytes, (spvPtr, spvLen) =>
      this._withBytes(entryBytes, (entPtr, entLen) =>
        this.exports.naga_spv_to_glsl(spvPtr, spvLen, stageCode, entPtr, entLen) >>> 0
      )
    );
    if (status === 0) {
      return { ok: true, glsl: this._readBuf(this.exports.naga_result_ptr, this.exports.naga_result_len), error: "" };
    }
    return { ok: false, glsl: "", error: this._readBuf(this.exports.naga_error_ptr, this.exports.naga_error_len) };
  }
}
