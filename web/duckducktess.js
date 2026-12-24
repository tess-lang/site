// Browser & Node ES module wrapper for the freestanding `duckducktess.wasm` search engine.

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

let sharedPromise = null;

export class DuckDuckTess {
  constructor(instance, entryCount, binarySize) {
    this.instance = instance;
    this.exports = instance.exports;
    this._entryCount = entryCount >>> 0;
    this.binarySize = binarySize >>> 0;
  }

  static async load({
    wasmUrl = "./duckducktess.wasm",
    indexUrl = "./search-index.json",
    wasmBytes = null,
    indexBytes = null,
  } = {}) {
    let wBytes = wasmBytes;
    let iBytes = indexBytes;

    if (!wBytes || !iBytes) {
      const [wResp, iResp] = await Promise.all([
        wBytes ? Promise.resolve(null) : fetch(wasmUrl),
        iBytes ? Promise.resolve(null) : fetch(indexUrl),
      ]);
      if (wResp) {
        if (!wResp.ok) throw new Error(`Failed to fetch ${wasmUrl}: ${wResp.status}`);
        wBytes = new Uint8Array(await wResp.arrayBuffer());
      }
      if (iResp) {
        if (!iResp.ok) throw new Error(`Failed to fetch ${indexUrl}: ${iResp.status}`);
        iBytes = new Uint8Array(await iResp.arrayBuffer());
      }
    }

    if (!(wBytes instanceof Uint8Array)) wBytes = new Uint8Array(wBytes);
    if (typeof iBytes === "string") iBytes = encoder.encode(iBytes);
    else if (!(iBytes instanceof Uint8Array)) iBytes = new Uint8Array(iBytes);

    const { instance } = await WebAssembly.instantiate(wBytes, {});
    const exp = instance.exports;

    const ptr = exp.ddt_alloc(iBytes.length) >>> 0;
    if (iBytes.length > 0 && ptr === 0) {
      throw new Error("ddt_alloc failed while loading search index");
    }
    let count = 0;
    try {
      new Uint8Array(exp.memory.buffer, ptr, iBytes.length).set(iBytes);
      count = exp.ddt_load_index(ptr, iBytes.length) >>> 0;
    } finally {
      if (ptr !== 0) exp.ddt_free(ptr, iBytes.length);
    }
    if (count === 0) {
      throw new Error("duckducktess failed to load search-index.json");
    }
    return new DuckDuckTess(instance, count, wBytes.byteLength);
  }

  static loadShared(searchBase = "./") {
    const base = searchBase.endsWith("/") ? searchBase : `${searchBase}/`;
    if (!sharedPromise) {
      sharedPromise = DuckDuckTess.load({
        wasmUrl: `${base}duckducktess.wasm`,
        indexUrl: `${base}search-index.json`,
      }).catch((err) => {
        sharedPromise = null;
        throw err;
      });
    }
    return sharedPromise;
  }

  entryCount() {
    return this.exports.ddt_entry_count() >>> 0;
  }

  _writeUtf8(text) {
    if (!text) return { ptr: 0, len: 0 };
    const bytes = encoder.encode(text);
    const ptr = this.exports.ddt_alloc(bytes.length) >>> 0;
    if (bytes.length > 0 && ptr === 0) {
      throw new Error("ddt_alloc failed");
    }
    new Uint8Array(this.exports.memory.buffer, ptr, bytes.length).set(bytes);
    return { ptr, len: bytes.length };
  }

  search(query, { pkg = "", kind = "", limit = 50 } = {}) {
    const t0 = performance.now();
    const qBuf = this._writeUtf8(query || "");
    const pBuf = this._writeUtf8(pkg || "");
    const kBuf = this._writeUtf8(kind || "");
    let status = 1;
    let rawJson = "";
    try {
      status =
        this.exports.ddt_search(
          qBuf.ptr,
          qBuf.len,
          pBuf.ptr,
          pBuf.len,
          kBuf.ptr,
          kBuf.len,
          limit >>> 0
        ) >>> 0;
      const rPtr = this.exports.ddt_result_ptr() >>> 0;
      const rLen = this.exports.ddt_result_len() >>> 0;
      if (rPtr && rLen) {
        const copy = new Uint8Array(this.exports.memory.buffer, rPtr, rLen).slice();
        rawJson = decoder.decode(copy);
      }
    } finally {
      if (kBuf.ptr) this.exports.ddt_free(kBuf.ptr, kBuf.len);
      if (pBuf.ptr) this.exports.ddt_free(pBuf.ptr, pBuf.len);
      if (qBuf.ptr) this.exports.ddt_free(qBuf.ptr, qBuf.len);
    }
    const elapsedMs = performance.now() - t0;
    if (status !== 0 || !rawJson) {
      return { query, mode: "empty", total: 0, indexed: this._entryCount, hits: [], elapsedMs };
    }
    const parsed = JSON.parse(rawJson);
    parsed.elapsedMs = elapsedMs;
    return parsed;
  }
}
