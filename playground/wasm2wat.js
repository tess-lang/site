// zero-dependency WebAssembly 32-bit binary -> WAT disassembler
// supports Wasm 2.0 core instructions, multi-memory, bulk memory, sign-extension,
// saturating truncations, standardized Exception Handling (tag, exnref, try_table, throw, throw_ref),
// typed function references, and WasmFX stack-switching (cont, cont.new, cont.bind, suspend, resume, resume_throw)

const textDecoder = new TextDecoder("utf-8");

const VAL_TYPES = {
  0x7f: "i32",
  0x7e: "i64",
  0x7d: "f32",
  0x7c: "f64",
  0x7b: "v128",
  0x70: "funcref",
  0x6f: "externref",
  0x69: "exnref",
};

const SIMPLE_OPS = {
  0x00: "unreachable",
  0x01: "nop",
  0x0a: "throw_ref",
  0x0f: "return",
  0x1a: "drop",
  0x1b: "select",
  // i32 comparisons
  0x45: "i32.eqz", 0x46: "i32.eq", 0x47: "i32.ne",
  0x48: "i32.lt_s", 0x49: "i32.lt_u", 0x4a: "i32.gt_s", 0x4b: "i32.gt_u",
  0x4c: "i32.le_s", 0x4d: "i32.le_u", 0x4e: "i32.ge_s", 0x4f: "i32.ge_u",
  // i64 comparisons
  0x50: "i64.eqz", 0x51: "i64.eq", 0x52: "i64.ne",
  0x53: "i64.lt_s", 0x54: "i64.lt_u", 0x55: "i64.gt_s", 0x56: "i64.gt_u",
  0x57: "i64.le_s", 0x58: "i64.le_u", 0x59: "i64.ge_s", 0x5a: "i64.ge_u",
  // f32 comparisons
  0x5b: "f32.eq", 0x5c: "f32.ne", 0x5d: "f32.lt", 0x5e: "f32.gt", 0x5f: "f32.le", 0x60: "f32.ge",
  // f64 comparisons
  0x61: "f64.eq", 0x62: "f64.ne", 0x63: "f64.lt", 0x64: "f64.gt", 0x65: "f64.le", 0x66: "f64.ge",
  // i32 numeric
  0x67: "i32.clz", 0x68: "i32.ctz", 0x69: "i32.popcnt",
  0x6a: "i32.add", 0x6b: "i32.sub", 0x6c: "i32.mul",
  0x6d: "i32.div_s", 0x6e: "i32.div_u", 0x6f: "i32.rem_s", 0x70: "i32.rem_u",
  0x71: "i32.and", 0x72: "i32.or", 0x73: "i32.xor",
  0x74: "i32.shl", 0x75: "i32.shr_s", 0x76: "i32.shr_u", 0x77: "i32.rotl", 0x78: "i32.rotr",
  // i64 numeric
  0x79: "i64.clz", 0x7a: "i64.ctz", 0x7b: "i64.popcnt",
  0x7c: "i64.add", 0x7d: "i64.sub", 0x7e: "i64.mul",
  0x7f: "i64.div_s", 0x80: "i64.div_u", 0x81: "i64.rem_s", 0x82: "i64.rem_u",
  0x83: "i64.and", 0x84: "i64.or", 0x85: "i64.xor",
  0x86: "i64.shl", 0x87: "i64.shr_s", 0x88: "i64.shr_u", 0x89: "i64.rotl", 0x8a: "i64.rotr",
  // f32 numeric
  0x8b: "f32.abs", 0x8c: "f32.neg", 0x8d: "f32.ceil", 0x8e: "f32.floor",
  0x8f: "f32.trunc", 0x90: "f32.nearest", 0x91: "f32.sqrt",
  0x92: "f32.add", 0x93: "f32.sub", 0x94: "f32.mul", 0x95: "f32.div",
  0x96: "f32.min", 0x97: "f32.max", 0x98: "f32.copysign",
  // f64 numeric
  0x99: "f64.abs", 0x9a: "f64.neg", 0x9b: "f64.ceil", 0x9c: "f64.floor",
  0x9d: "f64.trunc", 0x9e: "f64.nearest", 0x9f: "f64.sqrt",
  0xa0: "f64.add", 0xa1: "f64.sub", 0xa2: "f64.mul", 0xa3: "f64.div",
  0xa4: "f64.min", 0xa5: "f64.max", 0xa6: "f64.copysign",
  // conversions
  0xa7: "i32.wrap_i64",
  0xa8: "i32.trunc_f32_s", 0xa9: "i32.trunc_f32_u", 0xaa: "i32.trunc_f64_s", 0xab: "i32.trunc_f64_u",
  0xac: "i64.extend_i32_s", 0xad: "i64.extend_i32_u",
  0xae: "i64.trunc_f32_s", 0xaf: "i64.trunc_f32_u", 0xb0: "i64.trunc_f64_s", 0xb1: "i64.trunc_f64_u",
  0xb2: "f32.convert_i32_s", 0xb3: "f32.convert_i32_u", 0xb4: "f32.convert_i64_s", 0xb5: "f32.convert_i64_u",
  0xb6: "f32.demote_f64",
  0xb7: "f64.convert_i32_s", 0xb8: "f64.convert_i32_u", 0xb9: "f64.convert_i64_s", 0xba: "f64.convert_i64_u",
  0xbb: "f64.promote_f32",
  0xbc: "i32.reinterpret_f32", 0xbd: "i64.reinterpret_f64", 0xbe: "f32.reinterpret_i32", 0xbf: "f64.reinterpret_i64",
  // sign extension
  0xc0: "i32.extend8_s", 0xc1: "i32.extend16_s",
  0xc2: "i64.extend8_s", 0xc3: "i64.extend16_s", 0xc4: "i64.extend32_s",
  // reference
  0xd1: "ref.is_null",
};

// [mnemonic, naturalAlignLog2]
const MEM_OPS = {
  0x28: ["i32.load", 2],
  0x29: ["i64.load", 3],
  0x2a: ["f32.load", 2],
  0x2b: ["f64.load", 3],
  0x2c: ["i32.load8_s", 0],
  0x2d: ["i32.load8_u", 0],
  0x2e: ["i32.load16_s", 1],
  0x2f: ["i32.load16_u", 1],
  0x30: ["i64.load8_s", 0],
  0x31: ["i64.load8_u", 0],
  0x32: ["i64.load16_s", 1],
  0x33: ["i64.load16_u", 1],
  0x34: ["i64.load32_s", 2],
  0x35: ["i64.load32_u", 2],
  0x36: ["i32.store", 2],
  0x37: ["i64.store", 3],
  0x38: ["f32.store", 2],
  0x39: ["f64.store", 3],
  0x3a: ["i32.store8", 0],
  0x3b: ["i32.store16", 1],
  0x3c: ["i64.store8", 0],
  0x3d: ["i64.store16", 1],
  0x3e: ["i64.store32", 2],
};

const FC_SAT_OPS = {
  0: "i32.trunc_sat_f32_s",
  1: "i32.trunc_sat_f32_u",
  2: "i32.trunc_sat_f64_s",
  3: "i32.trunc_sat_f64_u",
  4: "i64.trunc_sat_f32_s",
  5: "i64.trunc_sat_f32_u",
  6: "i64.trunc_sat_f64_s",
  7: "i64.trunc_sat_f64_u",
};

class Reader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.end = end;
  }

  get eof() {
    return this.pos >= this.end;
  }

  u8() {
    if (this.pos >= this.end) throw new Error("unexpected EOF");
    return this.bytes[this.pos++];
  }

  peek() {
    return this.bytes[this.pos];
  }

  slice(len) {
    const out = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  uleb32() {
    let res = 0;
    let shift = 0;
    while (true) {
      const b = this.u8();
      res |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res >>> 0;
      shift += 7;
    }
  }

  sleb32() {
    let res = 0;
    let shift = 0;
    let b;
    while (true) {
      b = this.u8();
      res |= (b & 0x7f) << shift;
      shift += 7;
      if ((b & 0x80) === 0) break;
    }
    if (shift < 32 && (b & 0x40) !== 0) {
      res |= ~0 << shift;
    }
    return res | 0;
  }

  sleb64() {
    let res = 0n;
    let shift = 0n;
    let b;
    while (true) {
      b = this.u8();
      res |= BigInt(b & 0x7f) << shift;
      shift += 7n;
      if ((b & 0x80) === 0) break;
    }
    if (shift < 64n && (b & 0x40) !== 0) {
      res |= -1n << shift;
    }
    return BigInt.asIntN(64, res);
  }

  f32() {
    const v = this.dv.getFloat32(this.pos, true);
    const bits = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return formatFloat(v, bits, 32);
  }

  f64() {
    const v = this.dv.getFloat64(this.pos, true);
    const lo = this.dv.getUint32(this.pos, true);
    const hi = this.dv.getUint32(this.pos + 4, true);
    this.pos += 8;
    const bits = (BigInt(hi) << 32n) | BigInt(lo);
    return formatFloat(v, bits, 64);
  }

  name() {
    const len = this.uleb32();
    return textDecoder.decode(this.slice(len));
  }

  heapType() {
    const ht = Number(this.sleb64());
    if (ht >= 0) return String(ht);
    const absTypes = {
      [-16]: "func",
      [-17]: "extern",
      [-23]: "exn",
      [-24]: "cont",
      [-18]: "any",
      [-19]: "eq",
      [-20]: "i31",
      [-21]: "struct",
      [-22]: "array",
      [-13]: "nofunc",
      [-14]: "noextern",
      [-15]: "none",
      [-12]: "noexn",
      [-11]: "nocont",
    };
    return absTypes[ht] ?? String(ht);
  }

  valType() {
    const b = this.u8();
    if (b === 0x64) return `(ref ${this.heapType()})`;
    if (b === 0x63) return `(ref null ${this.heapType()})`;
    return VAL_TYPES[b] ?? `0x${b.toString(16)}`;
  }

  limits() {
    const flag = this.u8();
    const min = this.uleb32();
    const max = (flag & 0x01) !== 0 ? this.uleb32() : null;
    return { min, max };
  }
}

function formatFloat(v, bits, width) {
  if (Number.isNaN(v)) {
    const sign = width === 32 ? (bits >>> 31) !== 0 : (bits >> 63n) !== 0n;
    const payload = width === 32 ? (bits & 0x7fffff) : (bits & 0xfffffffffffffn);
    const canon = width === 32 ? 0x400000 : 0x8000000000000n;
    const pfx = sign ? "-" : "";
    return payload === canon ? `${pfx}nan` : `${pfx}nan:0x${payload.toString(16)}`;
  }
  if (!Number.isFinite(v)) return v < 0 ? "-inf" : "inf";
  if (Object.is(v, -0)) return "-0.0";
  const s = String(v);
  return s.includes(".") || s.includes("e") || s.includes("E") ? s : `${s}.0`;
}

function quoteWatString(str) {
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (str[i] === "\\") out += "\\\\";
    else if (str[i] === '"') out += '\\"';
    else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += "\\" + code.toString(16).padStart(2, "0");
    else out += str[i];
  }
  return out + '"';
}

function quoteWatBytes(bytes) {
  let out = '"';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x5c) out += "\\\\";
    else if (b === 0x22) out += '\\"';
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += "\\" + b.toString(16).padStart(2, "0");
  }
  return out + '"';
}

function formatSignature(ft) {
  const parts = [];
  if (ft.params.length) parts.push(`(param ${ft.params.join(" ")})`);
  if (ft.results.length) parts.push(`(result ${ft.results.join(" ")})`);
  return parts.join(" ");
}

function formatLimits(lim) {
  return lim.max !== null ? `${lim.min} ${lim.max}` : `${lim.min}`;
}

function formatBlockType(r, types) {
  const b = r.peek();
  if (b === 0x40) {
    r.u8();
    return "";
  }
  if (VAL_TYPES[b] || b === 0x63 || b === 0x64) {
    return ` (result ${r.valType()})`;
  }
  const tidx = Number(r.sleb64());
  const ft = types[tidx];
  if (!ft || ft.kind === "cont") return ` (type ${tidx})`;
  const sig = formatSignature(ft);
  return sig ? ` (type ${tidx}) ${sig}` : ` (type ${tidx})`;
}

function formatMemArg(r, naturalAlign) {
  const rawAlign = r.uleb32();
  const hasMemIdx = (rawAlign & 0x40) !== 0;
  const alignLog2 = rawAlign & ~0x40;
  const memIdx = hasMemIdx ? r.uleb32() : 0;
  const offset = r.uleb32();

  const parts = [];
  if (memIdx !== 0) parts.push(`${memIdx}`);
  if (offset !== 0) parts.push(`offset=${offset}`);
  if (alignLog2 !== naturalAlign) parts.push(`align=${1 << alignLog2}`);
  return parts.length ? " " + parts.join(" ") : "";
}

function decodeExpr(r, types, baseIndent = 4, stopAtEnd = true) {
  const lines = [];
  let depth = 0;
  const pad = (d) => " ".repeat(baseIndent + d * 2);

  while (!r.eof) {
    const op = r.u8();

    if (op === 0x0b) {
      if (depth === 0) {
        if (stopAtEnd) break;
        lines.push(`${pad(0)}end`);
        break;
      }
      depth--;
      lines.push(`${pad(depth)}end`);
      continue;
    }

    if (op === 0x05) {
      const d = Math.max(0, depth - 1);
      lines.push(`${pad(d)}else`);
      continue;
    }

    if (op === 0x02 || op === 0x03 || op === 0x04) {
      const kw = op === 0x02 ? "block" : op === 0x03 ? "loop" : "if";
      const bt = formatBlockType(r, types);
      lines.push(`${pad(depth)}${kw}${bt}`);
      depth++;
      continue;
    }

    if (op === 0x1f) {
      // try_table blocktype vec(catch)
      const bt = formatBlockType(r, types);
      const nCatches = r.uleb32();
      const catches = [];
      for (let i = 0; i < nCatches; i++) {
        const kind = r.u8();
        if (kind === 0x00) {
          const tag = r.uleb32();
          const lbl = r.uleb32();
          catches.push(`(catch ${tag} ${lbl})`);
        } else if (kind === 0x01) {
          const tag = r.uleb32();
          const lbl = r.uleb32();
          catches.push(`(catch_ref ${tag} ${lbl})`);
        } else if (kind === 0x02) {
          const lbl = r.uleb32();
          catches.push(`(catch_all ${lbl})`);
        } else if (kind === 0x03) {
          const lbl = r.uleb32();
          catches.push(`(catch_all_ref ${lbl})`);
        } else {
          catches.push(`(catch_unknown_${kind})`);
        }
      }
      const cStr = catches.length ? " " + catches.join(" ") : "";
      lines.push(`${pad(depth)}try_table${bt}${cStr}`);
      depth++;
      continue;
    }

    if (SIMPLE_OPS[op]) {
      lines.push(`${pad(depth)}${SIMPLE_OPS[op]}`);
      continue;
    }

    if (MEM_OPS[op]) {
      const [mnem, natAlign] = MEM_OPS[op];
      lines.push(`${pad(depth)}${mnem}${formatMemArg(r, natAlign)}`);
      continue;
    }

    switch (op) {
      case 0x08: lines.push(`${pad(depth)}throw ${r.uleb32()}`); break;
      case 0x0c: lines.push(`${pad(depth)}br ${r.uleb32()}`); break;
      case 0x0d: lines.push(`${pad(depth)}br_if ${r.uleb32()}`); break;
      case 0x0e: {
        const count = r.uleb32();
        const targets = [];
        for (let i = 0; i < count; i++) targets.push(r.uleb32());
        targets.push(r.uleb32());
        lines.push(`${pad(depth)}br_table ${targets.join(" ")}`);
        break;
      }
      case 0x10: lines.push(`${pad(depth)}call ${r.uleb32()}`); break;
      case 0x11: {
        const tidx = r.uleb32();
        const tblIdx = r.uleb32();
        const tblPart = tblIdx !== 0 ? ` ${tblIdx}` : "";
        lines.push(`${pad(depth)}call_indirect${tblPart} (type ${tidx})`);
        break;
      }
      case 0x1c: {
        const n = r.uleb32();
        const vts = [];
        for (let i = 0; i < n; i++) vts.push(r.valType());
        lines.push(`${pad(depth)}select (result ${vts.join(" ")})`);
        break;
      }
      case 0x20: lines.push(`${pad(depth)}local.get ${r.uleb32()}`); break;
      case 0x21: lines.push(`${pad(depth)}local.set ${r.uleb32()}`); break;
      case 0x22: lines.push(`${pad(depth)}local.tee ${r.uleb32()}`); break;
      case 0x23: lines.push(`${pad(depth)}global.get ${r.uleb32()}`); break;
      case 0x24: lines.push(`${pad(depth)}global.set ${r.uleb32()}`); break;
      case 0x3f: {
        const midx = r.uleb32();
        lines.push(`${pad(depth)}memory.size${midx ? ` ${midx}` : ""}`);
        break;
      }
      case 0x40: {
        const midx = r.uleb32();
        lines.push(`${pad(depth)}memory.grow${midx ? ` ${midx}` : ""}`);
        break;
      }
      case 0x41: lines.push(`${pad(depth)}i32.const ${r.sleb32()}`); break;
      case 0x42: lines.push(`${pad(depth)}i64.const ${r.sleb64()}`); break;
      case 0x43: lines.push(`${pad(depth)}f32.const ${r.f32()}`); break;
      case 0x44: lines.push(`${pad(depth)}f64.const ${r.f64()}`); break;
      case 0xd0: lines.push(`${pad(depth)}ref.null ${r.heapType()}`); break;
      case 0xd2: lines.push(`${pad(depth)}ref.func ${r.uleb32()}`); break;
      case 0xe0: lines.push(`${pad(depth)}cont.new ${r.uleb32()}`); break;
      case 0xe1: {
        const srcCt = r.uleb32();
        const dstCt = r.uleb32();
        lines.push(`${pad(depth)}cont.bind ${srcCt} ${dstCt}`);
        break;
      }
      case 0xe2: lines.push(`${pad(depth)}suspend ${r.uleb32()}`); break;
      case 0xe3: {
        const ct = r.uleb32();
        const nHandlers = r.uleb32();
        const handlers = [];
        for (let i = 0; i < nHandlers; i++) {
          const kind = r.u8();
          const tag = r.uleb32();
          if (kind === 0x00) {
            const lbl = r.uleb32();
            handlers.push(`(on ${tag} ${lbl})`);
          } else if (kind === 0x01) {
            handlers.push(`(on ${tag} switch)`);
          } else {
            handlers.push(`(on_unknown_${kind} ${tag})`);
          }
        }
        const hStr = handlers.length ? " " + handlers.join(" ") : "";
        lines.push(`${pad(depth)}resume ${ct}${hStr}`);
        break;
      }
      case 0xe4: {
        const ct = r.uleb32();
        const tagIdx = r.uleb32();
        const nHandlers = r.uleb32();
        const handlers = [];
        for (let i = 0; i < nHandlers; i++) {
          const kind = r.u8();
          const tag = r.uleb32();
          if (kind === 0x00) {
            const lbl = r.uleb32();
            handlers.push(`(on ${tag} ${lbl})`);
          } else if (kind === 0x01) {
            handlers.push(`(on ${tag} switch)`);
          } else {
            handlers.push(`(on_unknown_${kind} ${tag})`);
          }
        }
        const hStr = handlers.length ? " " + handlers.join(" ") : "";
        lines.push(`${pad(depth)}resume_throw ${ct} ${tagIdx}${hStr}`);
        break;
      }
      case 0xfc: {
        const sub = r.uleb32();
        if (FC_SAT_OPS[sub]) {
          lines.push(`${pad(depth)}${FC_SAT_OPS[sub]}`);
        } else if (sub === 8) {
          const d = r.uleb32();
          const m = r.uleb32();
          lines.push(`${pad(depth)}memory.init ${m ? `${m} ` : ""}${d}`);
        } else if (sub === 9) {
          lines.push(`${pad(depth)}data.drop ${r.uleb32()}`);
        } else if (sub === 10) {
          const dst = r.uleb32();
          const src = r.uleb32();
          const args = dst || src ? ` ${dst} ${src}` : "";
          lines.push(`${pad(depth)}memory.copy${args}`);
        } else if (sub === 11) {
          const m = r.uleb32();
          lines.push(`${pad(depth)}memory.fill${m ? ` ${m}` : ""}`);
        } else {
          lines.push(`${pad(depth)};; unknown 0xfc opcode ${sub}`);
        }
        break;
      }
      default:
        lines.push(`${pad(depth)};; unknown opcode 0x${op.toString(16)}`);
        break;
    }
  }

  return lines;
}

function decodeInlineConstExpr(r, types) {
  const lines = decodeExpr(r, types, 0, true);
  if (lines.length === 1) return `(${lines[0].trim()})`;
  return `(${lines.map((l) => l.trim()).join(" ")})`;
}

/**
 * Disassembles a Wasm32 binary (`Uint8Array`) into standard WebAssembly Text Format (`.wat`).
 */
export function wasm2wat(bytes) {
  if (!bytes || bytes.length < 8) return ";; empty binary";
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error("Invalid WebAssembly magic header");
  }

  const r = new Reader(bytes, 8, bytes.length);

  const types = [];
  const imports = [];
  const funcTypeIdxs = [];
  const tables = [];
  const memories = [];
  const tags = [];
  const globals = [];
  const exportsList = [];
  let startFunc = null;
  const elements = [];
  const bodies = [];
  const dataSegs = [];

  let importedFuncs = 0;
  let importedTables = 0;
  let importedMems = 0;
  let importedGlobals = 0;
  let importedTags = 0;

  while (!r.eof) {
    const secId = r.u8();
    const secLen = r.uleb32();
    const secEnd = r.pos + secLen;
    const sr = new Reader(bytes, r.pos, secEnd);
    r.pos = secEnd;

    switch (secId) {
      case 1: {
        // type
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const form = sr.u8();
          if (form === 0x60) {
            const np = sr.uleb32();
            const params = [];
            for (let j = 0; j < np; j++) params.push(sr.valType());
            const nr = sr.uleb32();
            const results = [];
            for (let j = 0; j < nr; j++) results.push(sr.valType());
            types.push({ kind: "func", params, results });
          } else if (form === 0x5d) {
            const funcTypeIdx = sr.uleb32();
            types.push({ kind: "cont", funcTypeIdx });
          } else {
            throw new Error(`Unsupported type form 0x${form.toString(16)}`);
          }
        }
        break;
      }
      case 2: {
        // import
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const mod = sr.name();
          const sym = sr.name();
          const kind = sr.u8();
          if (kind === 0x00) {
            imports.push({ kind: "func", idx: importedFuncs++, mod, sym, typeIdx: sr.uleb32() });
          } else if (kind === 0x01) {
            const elemType = sr.valType();
            const lim = sr.limits();
            imports.push({ kind: "table", idx: importedTables++, mod, sym, elemType, lim });
          } else if (kind === 0x02) {
            const lim = sr.limits();
            imports.push({ kind: "memory", idx: importedMems++, mod, sym, lim });
          } else if (kind === 0x03) {
            const vt = sr.valType();
            const mut = sr.u8() !== 0;
            imports.push({ kind: "global", idx: importedGlobals++, mod, sym, vt, mut });
          } else if (kind === 0x04) {
            const attr = sr.u8();
            const typeIdx = sr.uleb32();
            imports.push({ kind: "tag", idx: importedTags++, mod, sym, attr, typeIdx });
          }
        }
        break;
      }
      case 3: {
        // function
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) funcTypeIdxs.push(sr.uleb32());
        break;
      }
      case 4: {
        // table
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const elemType = sr.valType();
          const lim = sr.limits();
          tables.push({ idx: importedTables + i, elemType, lim });
        }
        break;
      }
      case 5: {
        // memory
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          memories.push({ idx: importedMems + i, lim: sr.limits() });
        }
        break;
      }
      case 13: {
        // tag (Wasm EH)
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const attr = sr.u8();
          const typeIdx = sr.uleb32();
          tags.push({ idx: importedTags + i, attr, typeIdx });
        }
        break;
      }
      case 6: {
        // global
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const vt = sr.valType();
          const mut = sr.u8() !== 0;
          const initExpr = decodeInlineConstExpr(sr, types);
          globals.push({ idx: importedGlobals + i, vt, mut, initExpr });
        }
        break;
      }
      case 7: {
        // export
        const count = sr.uleb32();
        const kindNames = ["func", "table", "memory", "global", "tag"];
        for (let i = 0; i < count; i++) {
          const name = sr.name();
          const kind = kindNames[sr.u8()] ?? "unknown";
          const idx = sr.uleb32();
          exportsList.push({ name, kind, idx });
        }
        break;
      }
      case 8: {
        // start
        startFunc = sr.uleb32();
        break;
      }
      case 9: {
        // element
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const flags = sr.uleb32();
          if (flags === 0) {
            const offset = decodeInlineConstExpr(sr, types);
            const n = sr.uleb32();
            const funcs = [];
            for (let j = 0; j < n; j++) funcs.push(sr.uleb32());
            elements.push({ idx: i, offset, funcs });
          } else if (flags === 3) {
            const elemKind = sr.u8();
            const n = sr.uleb32();
            const funcs = [];
            for (let j = 0; j < n; j++) funcs.push(sr.uleb32());
            elements.push({ idx: i, declare: true, elemKind, funcs });
          } else {
            elements.push({ idx: i, rawFlags: flags });
            break;
          }
        }
        break;
      }
      case 10: {
        // code
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const bodyLen = sr.uleb32();
          const bodyEnd = sr.pos + bodyLen;
          const br = new Reader(bytes, sr.pos, bodyEnd);
          sr.pos = bodyEnd;
          const localGroups = br.uleb32();
          const locals = [];
          for (let g = 0; g < localGroups; g++) {
            const n = br.uleb32();
            const vt = br.valType();
            for (let k = 0; k < n; k++) locals.push(vt);
          }
          const instrs = decodeExpr(br, types, 4, true);
          bodies.push({ locals, instrs });
        }
        break;
      }
      case 11: {
        // data
        const count = sr.uleb32();
        for (let i = 0; i < count; i++) {
          const flags = sr.uleb32();
          if (flags === 0) {
            const offset = decodeInlineConstExpr(sr, types);
            const dataLen = sr.uleb32();
            const raw = sr.slice(dataLen);
            dataSegs.push({ idx: i, memIdx: 0, offset, raw });
          } else if (flags === 1) {
            const dataLen = sr.uleb32();
            const raw = sr.slice(dataLen);
            dataSegs.push({ idx: i, passive: true, raw });
          } else if (flags === 2) {
            const memIdx = sr.uleb32();
            const offset = decodeInlineConstExpr(sr, types);
            const dataLen = sr.uleb32();
            const raw = sr.slice(dataLen);
            dataSegs.push({ idx: i, memIdx, offset, raw });
          }
        }
        break;
      }
      default:
        // custom or other section skipped
        break;
    }
  }

  // index exports by kind+idx for readable inline annotations
  const exportMap = new Map();
  for (const e of exportsList) {
    const k = `${e.kind}:${e.idx}`;
    if (!exportMap.has(k)) exportMap.set(k, []);
    exportMap.get(k).push(e.name);
  }
  const inlineExports = (kind, idx) => {
    const names = exportMap.get(`${kind}:${idx}`);
    if (!names) return "";
    return names.map((n) => ` (export ${quoteWatString(n)})`).join("");
  };

  const out = ["(module"];

  // types
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (t.kind === "cont") {
      out.push(`  (type (;${i};) (cont ${t.funcTypeIdx}))`);
    } else {
      const sig = formatSignature(t);
      out.push(`  (type (;${i};) (func${sig ? " " + sig : ""}))`);
    }
  }

  // imports
  for (const imp of imports) {
    const m = quoteWatString(imp.mod);
    const s = quoteWatString(imp.sym);
    if (imp.kind === "func") {
      out.push(`  (import ${m} ${s} (func (;${imp.idx};) (type ${imp.typeIdx})))`);
    } else if (imp.kind === "memory") {
      out.push(`  (import ${m} ${s} (memory (;${imp.idx};) ${formatLimits(imp.lim)}))`);
    } else if (imp.kind === "table") {
      out.push(`  (import ${m} ${s} (table (;${imp.idx};) ${formatLimits(imp.lim)} ${imp.elemType}))`);
    } else if (imp.kind === "global") {
      const gt = imp.mut ? `(mut ${imp.vt})` : imp.vt;
      out.push(`  (import ${m} ${s} (global (;${imp.idx};) ${gt}))`);
    } else if (imp.kind === "tag") {
      out.push(`  (import ${m} ${s} (tag (;${imp.idx};) (type ${imp.typeIdx})))`);
    }
  }

  // tables
  for (const t of tables) {
    out.push(`  (table (;${t.idx};)${inlineExports("table", t.idx)} ${formatLimits(t.lim)} ${t.elemType})`);
  }

  // memories
  for (const m of memories) {
    out.push(`  (memory (;${m.idx};)${inlineExports("memory", m.idx)} ${formatLimits(m.lim)})`);
  }

  // tags
  for (const t of tags) {
    const ft = types[t.typeIdx];
    const sig = ft ? formatSignature(ft) : "";
    out.push(`  (tag (;${t.idx};)${inlineExports("tag", t.idx)} (type ${t.typeIdx})${sig ? " " + sig : ""})`);
  }

  // globals
  for (const g of globals) {
    const gt = g.mut ? `(mut ${g.vt})` : g.vt;
    out.push(`  (global (;${g.idx};)${inlineExports("global", g.idx)} ${gt} ${g.initExpr})`);
  }

  // re-exported imports (if any export points to an imported index)
  for (const e of exportsList) {
    const isImported =
      (e.kind === "func" && e.idx < importedFuncs) ||
      (e.kind === "table" && e.idx < importedTables) ||
      (e.kind === "memory" && e.idx < importedMems) ||
      (e.kind === "global" && e.idx < importedGlobals) ||
      (e.kind === "tag" && e.idx < importedTags);
    if (isImported) {
      out.push(`  (export ${quoteWatString(e.name)} (${e.kind} ${e.idx}))`);
    }
  }

  // start
  if (startFunc !== null) {
    out.push(`  (start ${startFunc})`);
  }

  // elements
  for (const el of elements) {
    if (el.declare && el.funcs) {
      out.push(`  (elem (;${el.idx};) declare func ${el.funcs.join(" ")})`);
    } else if (el.funcs) {
      out.push(`  (elem (;${el.idx};) ${el.offset} func ${el.funcs.join(" ")})`);
    }
  }

  // functions
  for (let i = 0; i < funcTypeIdxs.length; i++) {
    const fidx = importedFuncs + i;
    const tidx = funcTypeIdxs[i];
    const ft = types[tidx];
    const sig = ft ? formatSignature(ft) : "";
    const body = bodies[i];
    out.push(`  (func (;${fidx};)${inlineExports("func", fidx)} (type ${tidx})${sig ? " " + sig : ""}`);
    if (body && body.locals.length > 0) {
      out.push(`    (local ${body.locals.join(" ")})`);
    }
    if (body) {
      for (const line of body.instrs) out.push(line);
    }
    out.push("  )");
  }

  // data
  for (const d of dataSegs) {
    if (d.passive) {
      out.push(`  (data (;${d.idx};) ${quoteWatBytes(d.raw)})`);
    } else if (d.memIdx === 0) {
      out.push(`  (data (;${d.idx};) ${d.offset} ${quoteWatBytes(d.raw)})`);
    } else {
      out.push(`  (data (;${d.idx};) (memory ${d.memIdx}) ${d.offset} ${quoteWatBytes(d.raw)})`);
    }
  }

  out.push(")");
  return out.join("\n") + "\n";
}
