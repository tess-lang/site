// Shared Tess syntax highlighter used across the static site and Playground.

const KEYWORDS = new Set([
  "public", "private", "protected", "test", "local", "shared",
  "newtype", "struct", "union", "enum", "external", "use", "using", "infer", "erase",
  "interface", "effect", "instance", "impl", "fun", "patt",
  "opt", "val", "ptr", "vec", "array", "slice", "buffer", "str", "select",
  "match", "if", "when", "unless", "do", "loop", "while", "until", "else", "in",
  "trap", "unreachable", "return", "unwind", "break", "continue",
  "with", "where", "not", "and", "or", "is", "orelse",
  "band", "bor", "bxor", "bshl", "bshr", "bnot",
  "defer", "catch",
]);

const LITERAL_WORDS = new Set(["undefined", "true", "false", "inf", "nan", "null"]);

const TOKEN_RE =
  /(;;[^\n]*)|("(?:\\.|[^"\\])*")|('(?:\\x[0-9A-Fa-f]{2}|\\u\{[0-9A-Fa-f_]+\}|\\.|[^'\\\n])')|(\/?unsafe(?:\/[a-zA-Z_][a-zA-Z0-9_]*)*\b)|(\.\.\.)|([.'][a-zA-Z0-9_]+\b)|(\\[a-zA-Z0-9_]*)|(\bself\b)|(\/?(?:[a-zA-Z_][a-zA-Z0-9_]*\/)+)([a-zA-Z_][a-zA-Z0-9_]*)?|(\/)([a-zA-Z_][a-zA-Z0-9_]*)|([a-zA-Z_][a-zA-Z0-9_]*)(\/)|(\b(?:0x[0-9A-Fa-f_]+|0b[01_]+|[0-9][0-9_]*(?:\.[0-9_]+)?)\b)|(\b_+\b)|(\b_?[A-Z][a-zA-Z0-9_]*\b)|(\b[a-z_][a-zA-Z0-9_]*\b)|(->|<-|=>|\+\+|--|\*\*|\.\.<|\.\.=|\.\*|\.\?|==|!=|<=|>=|[:=+\-*/!><?.|^~#$%&`@])/g;

export function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function highlightStringLiteral(str) {
  return str.replace(/\\.|[^\\]+/g, (part) =>
    part.startsWith("\\")
      ? `<span class="tok-keyword">${escapeHtml(part)}</span>`
      : escapeHtml(part)
  );
}

export function highlightTess(code) {
  let out = "";
  let lastIndex = 0;
  if (code.startsWith("#!")) {
    const nl = code.indexOf("\n");
    const end = nl === -1 ? code.length : nl;
    out += `<span class="tok-comment">${escapeHtml(code.slice(0, end))}</span>`;
    lastIndex = end;
  }
  TOKEN_RE.lastIndex = lastIndex;
  let m;
  while ((m = TOKEN_RE.exec(code)) !== null) {
    if (m.index > lastIndex) {
      out += escapeHtml(code.slice(lastIndex, m.index));
    }
    const tok = m[0];
    if (m[1]) {
      out += `<span class="tok-comment">${escapeHtml(tok)}</span>`;
    } else if (m[2]) {
      out += `<span class="tok-string">${highlightStringLiteral(tok)}</span>`;
    } else if (m[3]) {
      out += `<span class="tok-string">${escapeHtml(tok)}</span>`;
    } else if (m[4]) {
      out += `<span class="tok-unsafe">${escapeHtml(tok)}</span>`;
    } else if (m[5]) {
      out += `<span class="tok-op">${escapeHtml(tok)}</span>`;
    } else if (m[6]) {
      out += `<span class="tok-symbol">${escapeHtml(tok)}</span>`;
    } else if (m[7]) {
      out += `<span class="tok-escape">${escapeHtml(tok)}</span>`;
    } else if (m[8]) {
      out += `<span class="tok-self">${escapeHtml(tok)}</span>`;
    } else if (m[9]) {
      out += `<span class="tok-namespace">${escapeHtml(m[9])}</span>`;
      if (m[10]) out += `<span class="tok-payload">${escapeHtml(m[10])}</span>`;
    } else if (m[11]) {
      out += `<span class="tok-namespace">${escapeHtml(m[11])}</span>`;
      out += `<span class="tok-payload">${escapeHtml(m[12])}</span>`;
    } else if (m[13]) {
      out += `<span class="tok-payload">${escapeHtml(m[13])}</span>`;
      out += `<span class="tok-namespace">${escapeHtml(m[14])}</span>`;
    } else if (m[15] || m[16]) {
      out += `<span class="tok-number">${escapeHtml(tok)}</span>`;
    } else if (m[17]) {
      out += `<span class="tok-type">${escapeHtml(tok)}</span>`;
    } else if (m[18]) {
      if (KEYWORDS.has(tok)) {
        out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
      } else if (LITERAL_WORDS.has(tok)) {
        out += `<span class="tok-number">${escapeHtml(tok)}</span>`;
      } else {
        out += escapeHtml(tok);
      }
    } else if (m[19]) {
      out += `<span class="tok-op">${escapeHtml(tok)}</span>`;
    } else {
      out += escapeHtml(tok);
    }
    lastIndex = TOKEN_RE.lastIndex;
  }
  if (lastIndex < code.length) {
    out += escapeHtml(code.slice(lastIndex));
  }
  return out;
}
