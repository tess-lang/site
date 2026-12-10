import { TessCompiler, runTessWasm, formatWasmInspection } from "./tess-runtime.js";
import { TessShaderRunner } from "./shader-runner.js";
import { OptBridge } from "./opt-bridge.js";
import { wasm2wat } from "./wasm2wat.js";
import { EXAMPLES, EXAMPLES_TIMESTAMP } from "./examples.js";
import { escapeHtml, highlightTess } from "../assets/highlight.js";

const optBridge = new OptBridge();

const STORAGE_KEY = "tess_playground_source_v1";
const STORAGE_TIMESTAMP_KEY = "tess_playground_source_timestamp_v1";
const LAYOUT_STORAGE_KEY = "tess_playground_layout_v1";
const DEFAULT_SPLIT = { horizontal: 52, vertical: 48 };
const MIN_SPLIT_PCT = 12;
const MAX_SPLIT_PCT = 88;
const HORIZONTAL_MIN_WIDTH = 1088;
const VERTICAL_MIN_HEIGHT = 480;

const el = {
  status: document.getElementById("compiler-status"),
  exampleSelect: document.getElementById("example-select"),
  optSelect: document.getElementById("opt-select"),
  btnCompare: document.getElementById("btn-compare"),
  compareSelectWrap: document.getElementById("compare-select-wrap"),
  compareSelect: document.getElementById("compare-select"),
  btnLayoutHorizontal: document.getElementById("btn-layout-horizontal"),
  btnLayoutVertical: document.getElementById("btn-layout-vertical"),
  btnRun: document.getElementById("btn-run"),
  btnCheck: document.getElementById("btn-check"),
  btnDownload: document.getElementById("btn-download"),
  liveCheck: document.getElementById("live-check"),
  codeInput: document.getElementById("code-input"),
  diagLayer: document.getElementById("diag-layer"),
  highlightLayer: document.getElementById("highlight-layer"),
  highlightCode: document.getElementById("highlight-code"),
  gutter: document.getElementById("gutter"),
  cursorPos: document.getElementById("cursor-pos"),
  diagBar: document.getElementById("editor-diag-bar"),
  diagBarBadge: document.getElementById("diag-bar-badge"),
  diagBarLoc: document.getElementById("diag-bar-loc"),
  diagBarMsg: document.getElementById("diag-bar-msg"),
  diagBarJump: document.getElementById("diag-bar-jump"),
  editorFooter: document.getElementById("editor-footer"),
  runConfig: document.getElementById("run-config"),
  entrySelect: document.getElementById("entry-select"),
  entryArgs: document.getElementById("entry-args"),
  globalsRow: document.getElementById("globals-row"),
  globalFields: document.getElementById("global-fields"),
  tabs: document.getElementById("output-tabs"),
  runBadge: document.getElementById("run-badge"),
  panelOutput: document.getElementById("panel-output"),
  emptyState: document.getElementById("empty-state"),
  shaderStage: document.getElementById("shader-stage"),
  shaderCanvas: document.getElementById("shader-canvas"),
  shaderStats: document.getElementById("shader-stats"),
  btnShaderPause: document.getElementById("btn-shader-pause"),
  btnShaderReset: document.getElementById("btn-shader-reset"),
  outputContent: document.getElementById("output-content"),
  panelIr: document.getElementById("panel-ir"),
  panelCompare: document.getElementById("panel-compare"),
  compareSummary: document.getElementById("compare-summary"),
  compareLeftHeader: document.getElementById("compare-left-header"),
  compareRightHeader: document.getElementById("compare-right-header"),
  compareLeftCode: document.getElementById("compare-left-code"),
  compareRightCode: document.getElementById("compare-right-code"),
  panelHelp: document.getElementById("panel-help"),
  statsText: document.getElementById("stats-text"),
  workspace: document.getElementById("workspace"),
  paneEditor: document.getElementById("pane-editor"),
  splitter: document.getElementById("splitter"),
  hoverPopover: document.getElementById("hover-popover"),
};

const state = {
  compiler: null,
  shaderRunner: null,
  isShaderMode: false,
  lastShaderRun: null,
  lastWgsl: "",
  activeTab: "output",
  optLevel: "debug",
  compareEnabled: false,
  compareLevel: "release-safe",
  compareRenderSeq: 0,
  lastCompile: null,
  lastCompileSource: null,
  lastCompileOpt: null,
  lastRun: null,
  diagnostics: [],
  activeDiag: null,
  liveTimer: null,
  hoverTimer: null,
  hoverHideTimer: null,
  hoverRange: null,
  hoverOverPopover: false,
  charWidth: null,
  entryName: null,
  entryArgs: {},
  globalOverrides: {},
  layout: "vertical",
  splitPct: { ...DEFAULT_SPLIT },
};

const WAT_TOKEN_RE =
  /(\(;[^;]*;\)|;;[^\n]*)|("(?:\\.|[^"\\])*")|(\b(?:module|type|func|cont|import|export|memory|global|table|tag|elem|declare|data|start|param|result|local|mut|ref|null|on|switch|catch|catch_ref|catch_all|catch_all_ref)\b)|(\b(?:i32|i64|f32|f64|v128|funcref|externref|exnref)\b(?![.\w]))|(\b(?:block|loop|if|else|end|br|br_if|br_table|return|call|call_indirect|try_table|throw|throw_ref|suspend|resume|resume_throw|unreachable|nop|drop|select)\b)|(\b(?:(?:i32|i64|f32|f64|local|global|memory|ref|cont|data)\.[a-z0-9_]+)\b)|(\b-?(?:0x[0-9a-fA-F]+|[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?|inf|nan)\b)/g;

function highlightWat(wat) {
  let out = "";
  let lastIndex = 0;
  WAT_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = WAT_TOKEN_RE.exec(wat)) !== null) {
    if (m.index > lastIndex) out += escapeHtml(wat.slice(lastIndex, m.index));
    const tok = m[0];
    let cls = null;
    if (m[1]) cls = "tok-comment";
    else if (m[2]) cls = "tok-string";
    else if (m[3]) cls = "tok-keyword";
    else if (m[4]) cls = "tok-type";
    else if (m[5]) cls = "tok-unsafe";
    else if (m[6]) cls = "tok-namespace";
    else if (m[7]) cls = "tok-number";
    out += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    lastIndex = WAT_TOKEN_RE.lastIndex;
  }
  if (lastIndex < wat.length) out += escapeHtml(wat.slice(lastIndex));
  return out;
}

function summarizeDiagMsg(msg) {
  const oneLine = String(msg || "").replace(/\s+/g, " ").trim();
  return oneLine.length > 96 ? oneLine.slice(0, 95) + "…" : oneLine;
}

function renderDiagLayer(lines, diagByLine) {
  let html = "";
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const lineText = lines[i];
    const d = diagByLine.get(lineNum);
    if (!d) {
      html += `<span class="diag-line"> </span>`;
      continue;
    }
    const isFail = d.level === "fail";
    const lineCls = isFail ? "diag-line-fail" : "diag-line-warn";
    const sqCls = isFail ? "diag-squiggle-fail" : "diag-squiggle-warn";
    const badgeCls = isFail ? "fail" : "warn";

    const col0 = Math.max(0, Math.min((d.column || 1) - 1, lineText.length));
    const rawLen = Math.max(1, d.length || 1);
    const prefix = lineText.slice(0, col0);
    let spanText = lineText.slice(col0, col0 + rawLen);
    let suffix = lineText.slice(col0 + spanText.length);
    if (spanText.length === 0) {
      spanText = " ";
      suffix = "";
    }

    const shortMsg = summarizeDiagMsg(d.message);
    html +=
      `<span class="diag-line ${lineCls}">` +
      `${escapeHtml(prefix)}` +
      `<span class="${sqCls}">${escapeHtml(spanText)}</span>` +
      `${escapeHtml(suffix)}` +
      `<span class="diag-inline-msg ${badgeCls}">← ${escapeHtml(shortMsg)}</span>` +
      `</span>`;
  }
  el.diagLayer.innerHTML = html;
}

function getCursorLineCol() {
  const pos = el.codeInput.selectionStart || 0;
  const before = el.codeInput.value.slice(0, pos);
  const lines = before.split("\n");
  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

function jumpToLineCol(line, col) {
  const lines = el.codeInput.value.split("\n");
  const targetLine = Math.max(1, Math.min(line, lines.length));
  let offset = 0;
  for (let i = 0; i < targetLine - 1; i++) {
    offset += lines[i].length + 1;
  }
  const targetCol = Math.max(0, Math.min((col || 1) - 1, lines[targetLine - 1].length));
  offset += targetCol;

  el.codeInput.focus();
  el.codeInput.selectionStart = offset;
  el.codeInput.selectionEnd = offset;

  // scroll the target line into view
  const lineHeight = 21;
  const targetY = (targetLine - 1) * lineHeight;
  const viewH = el.codeInput.clientHeight;
  if (targetY < el.codeInput.scrollTop || targetY > el.codeInput.scrollTop + viewH - lineHeight * 2) {
    el.codeInput.scrollTop = Math.max(0, targetY - viewH / 3);
  }
  syncScroll();
  updateCursorPos();
}

function updateDiagBar() {
  if (!state.diagnostics.length) {
    el.diagBar.hidden = true;
    state.activeDiag = null;
    return;
  }
  const { line } = getCursorLineCol();
  const onLine =
    state.diagnostics.find((d) => d.line === line && d.level === "fail") ??
    state.diagnostics.find((d) => d.line === line);
  const chosen =
    onLine ??
    state.diagnostics.find((d) => d.level === "fail") ??
    state.diagnostics[0];

  state.activeDiag = chosen;
  const isWarn = chosen.level !== "fail";
  el.diagBar.hidden = false;
  el.diagBar.classList.toggle("is-warn", isWarn);
  el.diagBarBadge.textContent = isWarn ? "WARNING" : "ERROR";
  el.diagBarLoc.textContent = `Ln ${chosen.line}, Col ${chosen.column}`;
  el.diagBarMsg.textContent = chosen.message;
  el.diagBarJump.hidden = chosen.line === line;
}

function renderEditor() {
  const code = el.codeInput.value;
  el.highlightCode.innerHTML = highlightTess(code) + (code.endsWith("\n") ? " " : "");

  const lines = code.split("\n");
  const diagByLine = new Map();
  for (const d of state.diagnostics) {
    const prev = diagByLine.get(d.line);
    if (!prev || (prev.level !== "fail" && d.level === "fail")) {
      diagByLine.set(d.line, d);
    }
  }

  renderDiagLayer(lines, diagByLine);

  let gutterHtml = "";
  for (let i = 1; i <= lines.length; i++) {
    const d = diagByLine.get(i);
    const cls = d ? (d.level === "fail" ? " has-error" : " has-warn") : "";
    const titleAttr = d ? ` data-line="${i}" title="${escapeHtml(d.message)}"` : "";
    gutterHtml += `<div class="gutter-line${cls}"${titleAttr}>${i}</div>`;
  }
  el.gutter.innerHTML = gutterHtml;
  updateDiagBar();
  syncScroll();
}

function syncScroll() {
  el.highlightLayer.scrollTop = el.codeInput.scrollTop;
  el.highlightLayer.scrollLeft = el.codeInput.scrollLeft;
  el.diagLayer.scrollTop = el.codeInput.scrollTop;
  el.diagLayer.scrollLeft = el.codeInput.scrollLeft;
  el.gutter.scrollTop = el.codeInput.scrollTop;
}

function updateCursorPos() {
  const { line, col } = getCursorLineCol();
  el.cursorPos.textContent = `Ln ${line}, Col ${col}`;
  updateDiagBar();
}

function saveSource(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
    localStorage.setItem(
      STORAGE_TIMESTAMP_KEY,
      JSON.stringify({
        savedAt: Math.max(Date.now(), EXAMPLES_TIMESTAMP),
        examplesTimestamp: EXAMPLES_TIMESTAMP,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function clearSavedSource() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_TIMESTAMP_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadSavedSource() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved || saved.trim().length === 0) return null;

    const rawMeta = localStorage.getItem(STORAGE_TIMESTAMP_KEY);
    if (!rawMeta) {
      clearSavedSource();
      return null;
    }

    const meta = JSON.parse(rawMeta);
    const savedAt = Number(meta?.savedAt);
    const examplesTs = Number(meta?.examplesTimestamp);
    const isStale =
      !Number.isFinite(savedAt) ||
      savedAt < EXAMPLES_TIMESTAMP ||
      !Number.isFinite(examplesTs) ||
      examplesTs < EXAMPLES_TIMESTAMP;

    if (isStale) {
      clearSavedSource();
      return null;
    }

    return saved;
  } catch {
    clearSavedSource();
    return null;
  }
}

function setSource(code, { persist = true } = {}) {
  hideHover();
  el.codeInput.value = code;
  state.diagnostics = [];
  renderEditor();
  updateCursorPos();
  if (persist) saveSource(code);
}

// ---------------------------------------------------------------------------
// LSP Hover (inferred types, signatures & doc comments)
// ---------------------------------------------------------------------------

function measureCharWidth() {
  if (state.charWidth && state.charWidth > 0) return state.charWidth;
  const probe = document.createElement("span");
  const cs = getComputedStyle(el.codeInput);
  probe.style.position = "fixed";
  probe.style.visibility = "hidden";
  probe.style.whiteSpace = "pre";
  probe.style.fontFamily = cs.fontFamily;
  probe.style.fontSize = cs.fontSize;
  probe.style.letterSpacing = cs.letterSpacing;
  probe.style.fontVariantLigatures = "none";
  probe.textContent = "0".repeat(100);
  document.body.appendChild(probe);
  const w = probe.getBoundingClientRect().width / 100;
  probe.remove();
  if (w > 0) state.charWidth = w;
  return state.charWidth || 8.1;
}

function getEditorMetrics() {
  const cs = getComputedStyle(el.codeInput);
  const paddingLeft = parseFloat(cs.paddingLeft) || 14;
  const paddingTop = parseFloat(cs.paddingTop) || 12;
  const lineHeight = parseFloat(cs.lineHeight) || 21;
  return { paddingLeft, paddingTop, lineHeight, charWidth: measureCharWidth() };
}

function mouseEventToLineCol(e) {
  const rect = el.codeInput.getBoundingClientRect();
  const { paddingLeft, paddingTop, lineHeight, charWidth } = getEditorMetrics();
  const relX = e.clientX - rect.left - paddingLeft + el.codeInput.scrollLeft;
  const relY = e.clientY - rect.top - paddingTop + el.codeInput.scrollTop;
  if (relX < 0 || relY < 0) return null;

  const line = Math.floor(relY / lineHeight);
  const lines = el.codeInput.value.split("\n");
  if (line < 0 || line >= lines.length) return null;

  const lineText = lines[line];
  const col = Math.floor(relX / charWidth);
  if (col < 0 || col >= lineText.length) return null;

  const ch = lineText[col];
  if (!ch || ch === " " || ch === "\t" || ch === "\r") return null;

  return { line, col };
}

function isPosInHoverRange(line, col, range) {
  if (!range?.start || !range?.end) return false;
  if (line < range.start.line || line > range.end.line) return false;
  if (line === range.start.line && col < range.start.character) return false;
  if (line === range.end.line && col >= range.end.character) return false;
  return true;
}

function renderInlineMarkdown(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return html;
}

function renderHoverMarkdown(md) {
  const sections = md.split(/\n\n---\n\n/);
  const parts = [];
  for (let i = 0; i < sections.length; i++) {
    if (i > 0) parts.push('<div class="hover-divider"></div>');
    const sec = sections[i].trim();
    const fence = sec.match(/^```tess\n([\s\S]*?)\n```$/);
    if (fence) {
      parts.push(`<pre class="hover-code"><code>${highlightTess(fence[1])}</code></pre>`);
    } else {
      const paras = sec
        .split(/\n\n+/)
        .map((p) => `<p>${p.split("\n").map(renderInlineMarkdown).join("<br>")}</p>`)
        .join("");
      parts.push(`<div class="hover-doc">${paras}</div>`);
    }
  }
  return parts.join("");
}

function hideHover() {
  if (state.hoverTimer) {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = null;
  }
  if (state.hoverHideTimer) {
    clearTimeout(state.hoverHideTimer);
    state.hoverHideTimer = null;
  }
  state.hoverRange = null;
  el.hoverPopover.hidden = true;
}

function scheduleHideHover(delay = 120) {
  if (state.hoverHideTimer) clearTimeout(state.hoverHideTimer);
  state.hoverHideTimer = setTimeout(() => {
    state.hoverHideTimer = null;
    if (!state.hoverOverPopover) hideHover();
  }, delay);
}

function positionHoverPopover(line, col, range) {
  const rect = el.codeInput.getBoundingClientRect();
  const { paddingLeft, paddingTop, lineHeight, charWidth } = getEditorMetrics();
  const anchorLine = range?.start?.line ?? line;
  const anchorCol = range?.start?.character ?? col;

  const tokenX = rect.left + paddingLeft + anchorCol * charWidth - el.codeInput.scrollLeft;
  const tokenTop = rect.top + paddingTop + anchorLine * lineHeight - el.codeInput.scrollTop;
  const tokenBottom = tokenTop + lineHeight;

  el.hoverPopover.hidden = false;
  el.hoverPopover.style.left = "0px";
  el.hoverPopover.style.top = "0px";
  const popRect = el.hoverPopover.getBoundingClientRect();

  const margin = 10;
  let left = Math.max(margin, Math.min(tokenX, window.innerWidth - popRect.width - margin));
  let top = tokenTop - popRect.height - 6;
  if (top < margin) {
    top = tokenBottom + 6;
  }
  if (top + popRect.height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - popRect.height - margin);
  }

  el.hoverPopover.style.left = `${Math.round(left)}px`;
  el.hoverPopover.style.top = `${Math.round(top)}px`;
}

function triggerHoverAt(line, col) {
  if (!state.compiler) return;
  const hover = state.compiler.hover(el.codeInput.value, line, col);
  if (!hover || !hover.markdown) {
    hideHover();
    return;
  }
  state.hoverRange = hover.range ?? {
    start: { line, character: col },
    end: { line, character: col + 1 },
  };
  el.hoverPopover.innerHTML = renderHoverMarkdown(hover.markdown);
  positionHoverPopover(line, col, hover.range);
}

function setRunConfigVisible(visible) {
  el.runConfig.hidden = !visible;
  if (el.editorFooter) el.editorFooter.hidden = !visible;
}

function updateRunConfigUI(meta) {
  const exportsList = meta?.exports ?? [];
  const globalsList = (meta?.globals ?? []).filter((g) => g.mutable);

  const hasMultipleExports = exportsList.length > 1;
  const activeEntry =
    exportsList.find((e) => e.name === state.entryName) ??
    exportsList.find((e) => e.isEntry) ??
    exportsList.find((e) => e.name === "main") ??
    exportsList[0];

  const hasParams = (activeEntry?.params?.length ?? 0) > 0;
  const hasGlobals = globalsList.length > 0;

  if (!hasMultipleExports && !hasParams && !hasGlobals) {
    setRunConfigVisible(false);
    return;
  }

  setRunConfigVisible(true);
  state.entryName = activeEntry?.name ?? null;

  // populate entry selector
  el.entrySelect.innerHTML = "";
  for (const exp of exportsList) {
    const opt = document.createElement("option");
    opt.value = exp.name;
    opt.textContent = exp.name;
    if (exp.name === state.entryName) opt.selected = true;
    el.entrySelect.appendChild(opt);
  }

  // entry params
  el.entryArgs.innerHTML = "";
  if (activeEntry) {
    activeEntry.params.forEach((p, idx) => {
      const wrap = document.createElement("label");
      wrap.className = "cfg-field";
      const key = `${activeEntry.name}:${idx}`;
      const val = state.entryArgs[key] ?? "0";
      wrap.innerHTML = `<code>arg${idx}</code><span>(${p.type.kind}${p.type.bits || ""})</span>`;
      const input = document.createElement("input");
      input.className = "cfg-input";
      input.value = val;
      input.addEventListener("input", () => {
        state.entryArgs[key] = input.value;
      });
      wrap.appendChild(input);
      el.entryArgs.appendChild(wrap);
    });
  }

  // exported mutable globals
  el.globalsRow.hidden = !hasGlobals;
  el.globalFields.innerHTML = "";
  for (const g of globalsList) {
    const wrap = document.createElement("label");
    wrap.className = "cfg-field";
    wrap.innerHTML = `<code>${escapeHtml(g.name)}</code><span>=</span>`;
    const input = document.createElement("input");
    input.className = "cfg-input";
    input.placeholder = "default";
    input.value = state.globalOverrides[g.name] ?? "";
    input.addEventListener("input", () => {
      state.globalOverrides[g.name] = input.value;
    });
    wrap.appendChild(input);
    el.globalFields.appendChild(wrap);
  }
}

function addOutputCard(title, body, variant = "", rightLabel = "") {
  const card = document.createElement("div");
  card.className = `out-card${variant ? ` card-${variant}` : ""}`;

  const head = document.createElement("div");
  head.className = "out-card-head";
  const left = document.createElement("span");
  left.textContent = title;
  head.appendChild(left);
  if (rightLabel) {
    const right = document.createElement("span");
    right.textContent = rightLabel;
    head.appendChild(right);
  }
  card.appendChild(head);

  const pre = document.createElement("pre");
  pre.className = "out-pre";
  pre.textContent = body;
  card.appendChild(pre);

  el.outputContent.appendChild(card);
}

function renderOutputPanel() {
  el.outputContent.innerHTML = "";
  const comp = state.lastCompile;
  const run = state.lastRun;

  if (!comp) {
    el.emptyState.hidden = false;
    el.outputContent.hidden = true;
    el.runBadge.textContent = "";
    el.runBadge.className = "run-badge";
    return;
  }

  el.emptyState.hidden = true;
  el.outputContent.hidden = false;

  if (!comp.ok) {
    el.runBadge.textContent = `Compile error (${comp.meta.stage})`;
    el.runBadge.className = "run-badge err";
    addOutputCard("Compiler Diagnostics", comp.diagnosticsText || "Compilation failed.", "err");
    el.statsText.textContent = `Failed in ${comp.compileMs.toFixed(1)} ms`;
    return;
  }

  if (comp.diagnosticsText.trim()) {
    addOutputCard("Compiler Warnings", comp.diagnosticsText.trimEnd(), "warn");
  }

  if (state.isShaderMode) {
    const srun = state.lastShaderRun;
    if (srun) {
      if (srun.ok) {
        el.runBadge.textContent = srun.backend || "Shader";
        el.runBadge.className = "run-badge ok";
        if (el.outputContent.children.length === 0) {
          el.outputContent.hidden = true;
        }
      } else if (srun.webgpuUnsupported) {
        el.runBadge.textContent = "WebGPU required";
        el.runBadge.className = "run-badge warn";
        el.outputContent.hidden = false;
        addOutputCard("WebGPU Not Enabled in Browser", srun.error, "warn", "webgpu");
      } else {
        el.runBadge.textContent = "Shader error";
        el.runBadge.className = "run-badge err";
        el.outputContent.hidden = false;
        addOutputCard("Shader Error", srun.error || "Shader execution failed.", "err");
      }
    } else {
      el.runBadge.textContent = "Checked OK";
      el.runBadge.className = "run-badge ok";
      addOutputCard(
        "Check Passed",
        `Typecheck, MIR lowering, MIR verification, and SPIR-V emission succeeded (${comp.wasmBytes.length} bytes).`,
        "ok"
      );
    }

    const st = comp.meta?.stats;
    const parts = [`compile ${comp.compileMs.toFixed(1)} ms`];
    if (st) {
      parts.push(`${st.funcs} funcs, ${st.types} types`);
      parts.push(`${st.wasmBytes} B spv`);
    }
    el.statsText.textContent = parts.join("  ·  ");
    return;
  }

  if (run) {
    if (run.ok) {
      el.runBadge.textContent = "Success";
      el.runBadge.className = "run-badge ok";
      if (run.stdout) {
        addOutputCard("Console Output", run.stdout, "", "/io/stdout");
      }
      if (run.stderr) {
        addOutputCard("Standard Error", run.stderr, "warn", "/io/stderr");
      }
      if (run.resultFormatted !== null && run.resultFormatted !== undefined) {
        addOutputCard("Return Value", run.resultFormatted, "ok", state.entryName || "main");
      }
      if (!run.stdout && (run.resultFormatted === null || run.resultFormatted === undefined)) {
        addOutputCard(
          "Completed",
          "Program exited cleanly with unit `()` and no console output.",
          "ok",
          state.entryName || "main"
        );
      }
    } else if (run.wasmfxUnsupported) {
      el.runBadge.textContent = "WasmFX flag required";
      el.runBadge.className = "run-badge warn";
      addOutputCard("WasmFX Not Enabled in Browser", run.stderr, "warn", "stack-switching");
    } else {
      el.runBadge.textContent = "Runtime error";
      el.runBadge.className = "run-badge err";
      if (run.stdout) {
        addOutputCard("Console Output (before error)", run.stdout, "", "env/console_log");
      }
      addOutputCard("Runtime Error", run.stderr || "Execution failed.", "err");
    }
  } else {
    el.runBadge.textContent = "Checked OK";
    el.runBadge.className = "run-badge ok";
    addOutputCard(
      "Check Passed",
      `Typecheck, MIR lowering, MIR verification, and Wasm32 emission succeeded (${comp.wasmBytes.length} bytes).`,
      "ok"
    );
  }

  const st = comp.meta?.stats;
  const parts = [`compile ${comp.compileMs.toFixed(1)} ms`];
  if (run) parts.push(`run ${run.runMs.toFixed(1)} ms`);
  if (st) {
    parts.push(`${st.funcs} funcs, ${st.types} types, ${st.memories} mem${st.memories === 1 ? "" : "s"}`);
    parts.push(`${st.wasmBytes} B wasm`);
  }
  el.statsText.textContent = parts.join("  ·  ");
}

const OPT_PRESETS = {
  debug: { label: "Debug (unopt)", mirOpt: "none", optimizeEmitter: false, unchecked: false, wasmOpt: "none", spirvOpt: "none" },
  basic: { label: "Basic (MIR + Emit)", mirOpt: "basic", optimizeEmitter: true, unchecked: false, wasmOpt: "none", spirvOpt: "none" },
  "release-safe": { label: "Release Safe", mirOpt: "full", optimizeEmitter: true, unchecked: false, wasmOpt: "O2", spirvOpt: "O" },
  "release-fast": { label: "Release Fast", mirOpt: "full", optimizeEmitter: true, unchecked: true, wasmOpt: "O3", spirvOpt: "O" },
};

function currentOptOptions(level = state.optLevel) {
  const p = OPT_PRESETS[level] ?? OPT_PRESETS.debug;
  return {
    mirOpt: p.mirOpt,
    optimizeEmitter: p.optimizeEmitter,
    unchecked: p.unchecked,
  };
}

async function compileWithOpt(source, level = state.optLevel) {
  const preset = OPT_PRESETS[level] ?? OPT_PRESETS.debug;
  const comp = state.compiler.compile(source, currentOptOptions(level));
  if (!comp.ok || !comp.wasmBytes || comp.wasmBytes.length === 0) return comp;

  const isShader = comp.meta?.target === "spirv32" || (comp.meta?.shaders?.length ?? 0) > 0;
  if (isShader && preset.spirvOpt && preset.spirvOpt !== "none") {
    const res = await optBridge.spirvOpt(comp.wasmBytes, preset.spirvOpt);
    if (res.ok && res.bytes.length > 0) {
      comp.wasmBytes = res.bytes;
      const dis = state.compiler.disassembleSpv(res.bytes);
      if (dis) comp.spvText = dis;
      if (comp.meta?.stats) comp.meta.stats.wasmBytes = res.bytes.length;
    }
  } else if (!isShader && preset.wasmOpt && preset.wasmOpt !== "none") {
    const res = await optBridge.wasmOpt(comp.wasmBytes, preset.wasmOpt);
    if (res.ok && res.bytes.length > 0) {
      comp.wasmBytes = res.bytes;
      if (comp.meta?.stats) comp.meta.stats.wasmBytes = res.bytes.length;
    }
  }
  return comp;
}

function isComparableTab(tab) {
  return tab === "wat" || tab === "wgsl" || tab === "spv" || tab === "mir" || tab === "wasm";
}

function renderCompareTab(source) {
  const seq = ++state.compareRenderSeq;
  const leftPreset = OPT_PRESETS[state.optLevel] ?? OPT_PRESETS.debug;
  const rightPreset = OPT_PRESETS[state.compareLevel] ?? OPT_PRESETS["release-safe"];
  const leftOpts = currentOptOptions(state.optLevel);
  const rightOpts = currentOptOptions(state.compareLevel);

  el.panelOutput.hidden = true;
  el.panelHelp.hidden = true;
  el.panelIr.hidden = true;
  el.panelCompare.hidden = false;

  if (state.activeTab === "wat" || state.activeTab === "wasm" || state.activeTab === "spv" || state.activeTab === "wgsl") {
    const tab = state.activeTab;
    el.compareSummary.textContent = `Compiling ${leftPreset.label} vs ${rightPreset.label}…`;
    Promise.all([
      compileWithOpt(source, state.optLevel),
      compileWithOpt(source, state.compareLevel),
    ]).then(([leftComp, rightComp]) => {
      if (seq !== state.compareRenderSeq || !state.compareEnabled || state.activeTab !== tab) return;
      const leftBytes = leftComp.ok ? leftComp.wasmBytes.length : 0;
      const rightBytes = rightComp.ok ? rightComp.wasmBytes.length : 0;
      const delta = rightBytes - leftBytes;
      const pct = leftBytes > 0 ? ((delta / leftBytes) * 100).toFixed(1) : "0.0";
      const sign = delta > 0 ? "+" : "";
      const isShader =
        state.isShaderMode ||
        leftComp.meta?.target === "spirv32" ||
        rightComp.meta?.target === "spirv32";
      const unit = isShader ? "B spv" : "B";

      el.compareSummary.textContent = leftComp.ok && rightComp.ok
        ? `${leftPreset.label}: ${leftBytes} ${unit}  →  ${rightPreset.label}: ${rightBytes} ${unit} (${sign}${delta} B, ${sign}${pct}%)`
        : `Comparing ${leftPreset.label} vs ${rightPreset.label}`;

      if (tab === "spv") {
        el.compareLeftHeader.textContent = `${leftPreset.label} · SPIR-V · ${leftBytes} B`;
        el.compareRightHeader.textContent = `${rightPreset.label} · SPIR-V · ${rightBytes} B`;
        el.compareLeftCode.textContent = leftComp.ok
          ? (leftComp.spvText || "(no SPIR-V output)")
          : (leftComp.diagnosticsText || "Compilation failed.");
        el.compareRightCode.textContent = rightComp.ok
          ? (rightComp.spvText || "(no SPIR-V output)")
          : (rightComp.diagnosticsText || "Compilation failed.");
        return;
      }

      if (tab === "wgsl") {
        el.compareLeftHeader.textContent = `${leftPreset.label} · WGSL · ${leftBytes} B spv`;
        el.compareRightHeader.textContent = `${rightPreset.label} · WGSL · ${rightBytes} B spv`;
        el.compareLeftCode.textContent = leftComp.ok
          ? "Translating SPIR-V -> WGSL via Naga…"
          : (leftComp.diagnosticsText || "Compilation failed.");
        el.compareRightCode.textContent = rightComp.ok
          ? "Translating SPIR-V -> WGSL via Naga…"
          : (rightComp.diagnosticsText || "Compilation failed.");

        const runner = ensureShaderRunner();
        if (!runner) {
          if (leftComp.ok) el.compareLeftCode.textContent = "(WGSL translator unavailable)";
          if (rightComp.ok) el.compareRightCode.textContent = "(WGSL translator unavailable)";
          return;
        }

        Promise.all([
          leftComp.ok && leftComp.wasmBytes.length > 0 ? runner.translateWgsl(leftComp.wasmBytes) : Promise.resolve(null),
          rightComp.ok && rightComp.wasmBytes.length > 0 ? runner.translateWgsl(rightComp.wasmBytes) : Promise.resolve(null),
        ]).then(([leftWgsl, rightWgsl]) => {
          if (seq !== state.compareRenderSeq || !state.compareEnabled || state.activeTab !== "wgsl") return;
          const leftText = !leftComp.ok
            ? (leftComp.diagnosticsText || "Compilation failed.")
            : leftWgsl?.ok
              ? leftWgsl.wgsl
              : `Naga error: ${leftWgsl?.error || "translation failed"}`;
          const rightText = !rightComp.ok
            ? (rightComp.diagnosticsText || "Compilation failed.")
            : rightWgsl?.ok
              ? rightWgsl.wgsl
              : `Naga error: ${rightWgsl?.error || "translation failed"}`;

          el.compareLeftCode.textContent = leftText;
          el.compareRightCode.textContent = rightText;

          if (leftWgsl?.ok && rightWgsl?.ok) {
            const leftLines = leftText.split("\n").length;
            const rightLines = rightText.split("\n").length;
            const lineDelta = rightLines - leftLines;
            const lineSign = lineDelta > 0 ? "+" : "";
            el.compareSummary.textContent =
              `${leftPreset.label}: ${leftLines} lines (${leftBytes} B spv)  →  ${rightPreset.label}: ${rightLines} lines (${rightBytes} B spv) (${lineSign}${lineDelta} lines, ${sign}${delta} B, ${sign}${pct}%)`;
            el.compareLeftHeader.textContent = `${leftPreset.label} · WGSL · ${leftLines} lines (${leftBytes} B)`;
            el.compareRightHeader.textContent = `${rightPreset.label} · WGSL · ${rightLines} lines (${rightBytes} B)`;
          }
        });
        return;
      }

      el.compareLeftHeader.textContent = `${leftPreset.label} · ${leftBytes} ${unit}`;
      el.compareRightHeader.textContent = `${rightPreset.label} · ${rightBytes} ${unit}`;

      if (tab === "wat") {
        el.compareLeftCode.innerHTML = leftComp.ok ? highlightWat(wasm2wat(leftComp.wasmBytes)) : escapeHtml(leftComp.diagnosticsText || "Compilation failed.");
        el.compareRightCode.innerHTML = rightComp.ok ? highlightWat(wasm2wat(rightComp.wasmBytes)) : escapeHtml(rightComp.diagnosticsText || "Compilation failed.");
      } else {
        el.compareLeftCode.textContent = leftComp.ok ? formatWasmInspection(leftComp.wasmBytes, leftComp.meta) : (leftComp.diagnosticsText || "Compilation failed.");
        el.compareRightCode.textContent = rightComp.ok ? formatWasmInspection(rightComp.wasmBytes, rightComp.meta) : (rightComp.diagnosticsText || "Compilation failed.");
      }
    });
    return;
  }

  // MIR side-by-side comparison
  const leftDump = state.compiler.dump(source, "mir", leftOpts);
  const rightDump = state.compiler.dump(source, "mir", rightOpts);
  const leftLines = leftDump.ok ? leftDump.text.split("\n").length : 0;
  const rightLines = rightDump.ok ? rightDump.text.split("\n").length : 0;
  const delta = rightLines - leftLines;
  const sign = delta > 0 ? "+" : "";
  el.compareSummary.textContent = `${leftPreset.label} (MIR ${leftOpts.mirOpt}): ${leftLines} lines  →  ${rightPreset.label} (MIR ${rightOpts.mirOpt}): ${rightLines} lines (${sign}${delta})`;
  el.compareLeftHeader.textContent = `${leftPreset.label} · MIR (${leftOpts.mirOpt})`;
  el.compareRightHeader.textContent = `${rightPreset.label} · MIR (${rightOpts.mirOpt})`;
  el.compareLeftCode.textContent = leftDump.ok ? leftDump.text : (leftDump.diagnosticsText || "MIR dump failed.");
  el.compareRightCode.textContent = rightDump.ok ? rightDump.text : (rightDump.diagnosticsText || "MIR dump failed.");
}

function renderActiveTab() {
  for (const btn of el.tabs.querySelectorAll(".tab")) {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  }

  if (state.activeTab === "output") {
    el.panelOutput.hidden = false;
    el.panelIr.hidden = true;
    el.panelCompare.hidden = true;
    el.panelHelp.hidden = true;
    renderOutputPanel();
    return;
  }

  if (state.activeTab === "help") {
    el.panelOutput.hidden = true;
    el.panelIr.hidden = true;
    el.panelCompare.hidden = true;
    el.panelHelp.hidden = false;
    return;
  }

  if (
    state.compareEnabled &&
    state.compiler &&
    isComparableTab(state.activeTab)
  ) {
    renderCompareTab(el.codeInput.value);
    return;
  }

  el.panelOutput.hidden = true;
  el.panelCompare.hidden = true;
  el.panelHelp.hidden = true;
  el.panelIr.hidden = false;

  if (!state.compiler) {
    el.panelIr.textContent = "Compiler still loading…";
    return;
  }

  const optOpts = currentOptOptions();

  if (state.activeTab === "wat" || state.activeTab === "wasm" || state.activeTab === "wgsl" || state.activeTab === "spv") {
    const source = el.codeInput.value;
    const comp =
      state.lastCompile && state.lastCompileSource === source && state.lastCompileOpt === state.optLevel
        ? state.lastCompile
        : state.compiler.compile(source, optOpts);
    state.lastCompile = comp;
    state.lastCompileSource = source;
    state.lastCompileOpt = state.optLevel;
    el.btnDownload.disabled = !comp.ok || comp.wasmBytes.length === 0;
    if (!comp.ok) {
      state.diagnostics = comp.meta?.diagnostics ?? [];
      renderEditor();
      el.panelIr.textContent = comp.diagnosticsText || "Compilation failed.";
    } else if (state.activeTab === "spv") {
      el.panelIr.textContent = comp.spvText || "(no SPIR-V output)";
    } else if (state.activeTab === "wgsl") {
      const runner = ensureShaderRunner();
      if (state.lastWgsl) {
        el.panelIr.textContent = state.lastWgsl;
      } else if (runner && comp.wasmBytes.length > 0) {
        el.panelIr.textContent = "Translating SPIR-V -> WGSL via Naga…";
        runner.translateWgsl(comp.wasmBytes).then((res) => {
          state.lastWgsl = res.ok ? res.wgsl : `Naga error: ${res.error}`;
          if (state.activeTab === "wgsl" && !state.compareEnabled) el.panelIr.textContent = state.lastWgsl;
        });
      } else {
        el.panelIr.textContent = "(no WGSL output)";
      }
    } else if (state.activeTab === "wat") {
      try {
        const wat = wasm2wat(comp.wasmBytes);
        el.panelIr.innerHTML = highlightWat(wat);
      } catch (err) {
        el.panelIr.textContent = `Failed to disassemble WAT: ${err?.message || err}`;
      }
    } else {
      el.panelIr.textContent = formatWasmInspection(comp.wasmBytes, comp.meta);
    }
    return;
  }

  const dumpRes = state.compiler.dump(el.codeInput.value, state.activeTab, optOpts);
  if (!dumpRes.ok) {
    state.diagnostics = dumpRes.meta?.diagnostics ?? [];
    renderEditor();
    el.panelIr.textContent = dumpRes.diagnosticsText || `Failed to dump ${state.activeTab}.`;
  } else {
    el.panelIr.textContent = dumpRes.text || `(empty ${state.activeTab} output)`;
  }
}

function scheduleLiveCheck() {
  if (state.liveTimer) clearTimeout(state.liveTimer);
  if (!state.compiler || !el.liveCheck?.checked) return;
  state.liveTimer = setTimeout(() => {
    state.liveTimer = null;
    const source = el.codeInput.value;
    const comp = state.compiler.compile(source, currentOptOptions());
    state.lastCompile = comp;
    state.lastCompileSource = source;
    state.lastCompileOpt = state.optLevel;
    state.diagnostics = comp.meta?.diagnostics ?? [];
    el.btnDownload.disabled = !comp.ok || comp.wasmBytes.length === 0;
    renderEditor();
    if (state.activeTab !== "output" && state.activeTab !== "doc" && state.activeTab !== "spec") {
      renderActiveTab();
    }
  }, 260);
}

function setShaderModeUI(isShader) {
  state.isShaderMode = isShader;
  const watTab = el.tabs?.querySelector('[data-tab="wat"]');
  const wgslTab = el.tabs?.querySelector('[data-tab="wgsl"]');
  const spvTab = el.tabs?.querySelector('[data-tab="spv"]');
  if (watTab) watTab.hidden = isShader;
  if (wgslTab) wgslTab.hidden = !isShader;
  if (spvTab) spvTab.hidden = !isShader;
  if (isShader && state.activeTab === "wat") state.activeTab = "wgsl";
  if (!isShader && (state.activeTab === "wgsl" || state.activeTab === "spv")) state.activeTab = "wat";
  if (el.btnDownload) {
    el.btnDownload.textContent = isShader ? "↓ .spv" : "↓ .wasm";
    el.btnDownload.title = isShader ? "Download compiled .spv SPIR-V binary" : "Download compiled .wasm binary";
  }
  if (el.shaderStage) el.shaderStage.hidden = !isShader;
  if (!isShader && state.shaderRunner) {
    state.shaderRunner.stop();
  }
}

function ensureShaderRunner() {
  if (!state.shaderRunner && el.shaderCanvas) {
    state.shaderRunner = new TessShaderRunner(el.shaderCanvas, {
      onStats: ({ fps, frame, backend, width, height }) => {
        if (el.shaderStats) {
          el.shaderStats.textContent = `${backend} · ${width}×${height} · ${fps} FPS · #${frame}`;
        }
      },
      onError: (msg, opts = {}) => {
        const isWebGpuMissing = Boolean(opts.webgpuUnsupported);
        if (!isWebGpuMissing) console.error("[TessShaderRunner]", msg);
        if (el.shaderStats) el.shaderStats.textContent = isWebGpuMissing ? "WebGPU required" : "Shader error";
        state.lastShaderRun = { ok: false, webgpuUnsupported: isWebGpuMissing, error: msg };
        if (state.activeTab === "output") {
          renderOutputPanel();
        }
      },
    });
    el.btnShaderPause?.addEventListener("click", () => {
      const paused = state.shaderRunner.togglePause();
      el.btnShaderPause.textContent = paused ? "Resume" : "Pause";
    });
    el.btnShaderReset?.addEventListener("click", () => {
      state.shaderRunner.reset();
    });
  }
  return state.shaderRunner;
}

async function doCompile({ execute = true } = {}) {
  if (!state.compiler) return;
  if (state.liveTimer) {
    clearTimeout(state.liveTimer);
    state.liveTimer = null;
  }

  const source = el.codeInput.value;
  const comp = await compileWithOpt(source, state.optLevel);
  state.lastCompile = comp;
  state.lastCompileSource = source;
  state.lastCompileOpt = state.optLevel;
  state.lastRun = null;
  state.lastShaderRun = null;
  state.lastWgsl = "";
  state.diagnostics = comp.meta?.diagnostics ?? [];
  renderEditor();

  el.btnDownload.disabled = !comp.ok || comp.wasmBytes.length === 0;

  const isShader = comp.ok && (comp.meta?.target === "spirv32" || (comp.meta?.shaders?.length ?? 0) > 0);
  setShaderModeUI(isShader);

  if (comp.ok) {
    if (isShader) {
      setRunConfigVisible(false);
      el.emptyState.hidden = true;
      el.outputContent.hidden = true;
      const runner = ensureShaderRunner();
      if (runner) {
        if (execute) {
          const res = await runner.start(comp.wasmBytes, comp.meta);
          state.lastShaderRun = res;
          state.lastWgsl = res.wgsl || "";
          if (el.btnShaderPause) el.btnShaderPause.textContent = "Pause";
        } else {
          const res = await runner.translateWgsl(comp.wasmBytes);
          state.lastWgsl = res.ok ? res.wgsl : `Naga error: ${res.error}`;
        }
      }
    } else {
      updateRunConfigUI(comp.meta);
      if (execute) {
        const exportsList = comp.meta?.exports ?? [];
        const activeEntry =
          exportsList.find((e) => e.name === state.entryName) ??
          exportsList.find((e) => e.isEntry) ??
          exportsList.find((e) => e.name === "main") ??
          exportsList[0];

        const args = (activeEntry?.params ?? []).map(
          (_, i) => state.entryArgs[`${activeEntry.name}:${i}`] ?? "0"
        );

        state.lastRun = await runTessWasm(comp.wasmBytes, comp.meta, {
          entryName: activeEntry?.name,
          entryArgs: args,
          globalOverrides: state.globalOverrides,
        });
      }
    }
  } else {
    setRunConfigVisible(false);
  }

  renderActiveTab();
}

function downloadWasm() {
  const bytes = state.lastCompile?.wasmBytes;
  if (!bytes || bytes.length === 0) return;
  const isShader = state.isShaderMode;
  const blob = new Blob([bytes], { type: isShader ? "application/octet-stream" : "application/wasm" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = isShader ? "playground.spv" : "playground.wasm";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// editor keyboard ergonomics (Tab -> 4 spaces, auto-indent on Enter, Ctrl+Enter -> Run)
el.codeInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideHover();
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    hideHover();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    doCompile({ execute: !e.shiftKey });
    return;
  }

  if (e.key === "Tab") {
    e.preventDefault();
    const start = el.codeInput.selectionStart;
    const end = el.codeInput.selectionEnd;
    const val = el.codeInput.value;

    if (start === end) {
      if (e.shiftKey) {
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        const prefix = val.slice(lineStart, start);
        const remove = Math.min(4, prefix.match(/^ */)[0].length);
        if (remove > 0) {
          el.codeInput.value = val.slice(0, lineStart) + val.slice(lineStart + remove);
          el.codeInput.selectionStart = el.codeInput.selectionEnd = start - remove;
        }
      } else {
        el.codeInput.value = val.slice(0, start) + "    " + val.slice(end);
        el.codeInput.selectionStart = el.codeInput.selectionEnd = start + 4;
      }
    } else {
      const lineStart = val.lastIndexOf("\n", start - 1) + 1;
      const block = val.slice(lineStart, end);
      const updated = e.shiftKey
        ? block.replace(/^ {1,4}/gm, "")
        : block.replace(/^/gm, "    ");
      el.codeInput.value = val.slice(0, lineStart) + updated + val.slice(end);
      el.codeInput.selectionStart = lineStart;
      el.codeInput.selectionEnd = lineStart + updated.length;
    }
    state.diagnostics = [];
    renderEditor();
    updateCursorPos();
    scheduleLiveCheck();
    saveSource(el.codeInput.value);
    return;
  }

  if (e.key === "Enter") {
    const start = el.codeInput.selectionStart;
    const end = el.codeInput.selectionEnd;
    if (start === end) {
      const val = el.codeInput.value;
      const lineStart = val.lastIndexOf("\n", start - 1) + 1;
      const currentLine = val.slice(lineStart, start);
      const baseIndent = currentLine.match(/^ */)[0];
      const trimmed = currentLine.trimEnd();
      const extraIndent =
        trimmed.endsWith(".") || trimmed.endsWith("do") || trimmed.endsWith("with") || trimmed.endsWith("where") || trimmed.endsWith("{")
          ? "    "
          : "";
      e.preventDefault();
      const insert = "\n" + baseIndent + extraIndent;
      el.codeInput.value = val.slice(0, start) + insert + val.slice(end);
      el.codeInput.selectionStart = el.codeInput.selectionEnd = start + insert.length;
      state.diagnostics = [];
      renderEditor();
      updateCursorPos();
      scheduleLiveCheck();
      saveSource(el.codeInput.value);
    }
  }
});

// replace literal tabs on paste (Tess disallows raw tabs)
el.codeInput.addEventListener("input", () => {
  if (el.codeInput.value.includes("\t")) {
    const pos = el.codeInput.selectionStart;
    const before = el.codeInput.value.slice(0, pos);
    const expandedBefore = before.replace(/\t/g, "    ");
    el.codeInput.value = el.codeInput.value.replace(/\t/g, "    ");
    el.codeInput.selectionStart = el.codeInput.selectionEnd = expandedBefore.length;
  }
  state.diagnostics = [];
  renderEditor();
  updateCursorPos();
  scheduleLiveCheck();
  saveSource(el.codeInput.value);
});

el.codeInput.addEventListener("scroll", () => {
  syncScroll();
  hideHover();
});
el.codeInput.addEventListener("click", updateCursorPos);
el.codeInput.addEventListener("keyup", updateCursorPos);

el.codeInput.addEventListener("mousemove", (e) => {
  if (!state.compiler || dragging) return;
  if (state.hoverHideTimer) {
    clearTimeout(state.hoverHideTimer);
    state.hoverHideTimer = null;
  }
  const pos = mouseEventToLineCol(e);
  if (!pos) {
    if (state.hoverTimer) {
      clearTimeout(state.hoverTimer);
      state.hoverTimer = null;
    }
    if (!el.hoverPopover.hidden) scheduleHideHover(120);
    return;
  }
  if (!el.hoverPopover.hidden && isPosInHoverRange(pos.line, pos.col, state.hoverRange)) {
    return;
  }
  if (state.hoverTimer) clearTimeout(state.hoverTimer);
  state.hoverTimer = setTimeout(() => {
    state.hoverTimer = null;
    triggerHoverAt(pos.line, pos.col);
  }, 180);
});

el.codeInput.addEventListener("mouseleave", () => {
  if (state.hoverTimer) {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = null;
  }
  if (!el.hoverPopover.hidden) scheduleHideHover(150);
});

el.hoverPopover.addEventListener("mouseenter", () => {
  state.hoverOverPopover = true;
  if (state.hoverHideTimer) {
    clearTimeout(state.hoverHideTimer);
    state.hoverHideTimer = null;
  }
});

el.hoverPopover.addEventListener("mouseleave", () => {
  state.hoverOverPopover = false;
  scheduleHideHover(100);
});

window.addEventListener("resize", () => {
  state.charWidth = null;
  hideHover();
});

el.gutter.addEventListener("click", (e) => {
  const lineEl = e.target.closest(".gutter-line[data-line]");
  if (!lineEl) return;
  const line = Number(lineEl.dataset.line);
  const d = state.diagnostics.find((x) => x.line === line);
  if (d) jumpToLineCol(d.line, d.column);
});

el.diagBarJump.addEventListener("click", () => {
  if (state.activeDiag) {
    jumpToLineCol(state.activeDiag.line, state.activeDiag.column);
  }
});

// global shortcut
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && document.activeElement !== el.codeInput) {
    e.preventDefault();
    doCompile({ execute: !e.shiftKey });
  }
});

// buttons & controls
el.btnRun.addEventListener("click", () => doCompile({ execute: true }));
el.btnCheck.addEventListener("click", () => doCompile({ execute: false }));
el.btnDownload.addEventListener("click", downloadWasm);

el.entrySelect.addEventListener("change", () => {
  state.entryName = el.entrySelect.value;
  if (state.lastCompile?.ok) {
    updateRunConfigUI(state.lastCompile.meta);
  }
});

el.tabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  state.activeTab = btn.dataset.tab;
  renderActiveTab();
});

// examples dropdown
for (const ex of EXAMPLES) {
  const opt = document.createElement("option");
  opt.value = ex.id;
  opt.textContent = ex.title;
  el.exampleSelect.appendChild(opt);
}

el.exampleSelect.addEventListener("change", () => {
  const ex = EXAMPLES.find((x) => x.id === el.exampleSelect.value);
  if (!ex) return;
  state.entryName = null;
  state.entryArgs = {};
  state.globalOverrides = {};
  setSource(ex.code);
  if (state.compiler) doCompile({ execute: true });
});

// manual workspace layout & resizable splitter
function clampSplit(pct) {
  return Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, pct));
}

function saveLayoutState() {
  try {
    localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({
        layout: state.layout,
        splitPct: state.splitPct,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function applyLayout({ persist = true } = {}) {
  const isVertical = state.layout === "vertical";
  el.workspace.dataset.layout = state.layout;
  el.splitter.setAttribute("aria-orientation", isVertical ? "horizontal" : "vertical");

  el.btnLayoutHorizontal.classList.toggle("active", !isVertical);
  el.btnLayoutHorizontal.setAttribute("aria-pressed", String(!isVertical));
  el.btnLayoutVertical.classList.toggle("active", isVertical);
  el.btnLayoutVertical.setAttribute("aria-pressed", String(isVertical));

  const pct = clampSplit(state.splitPct[state.layout] ?? DEFAULT_SPLIT[state.layout]);
  state.splitPct[state.layout] = pct;
  el.paneEditor.style.flex = `0 0 ${pct}%`;

  if (persist) saveLayoutState();
}

function guessInitialLayout() {
  const rect = el.workspace.getBoundingClientRect();
  const width = rect.width || window.innerWidth;
  const height = rect.height || window.innerHeight;
  if (width >= HORIZONTAL_MIN_WIDTH && width >= height) return "horizontal";
  if (height < VERTICAL_MIN_HEIGHT && width > height) return "horizontal";
  return "vertical";
}

function loadLayoutState() {
  let hasPersistedLayout = false;
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.layout === "horizontal" || parsed?.layout === "vertical") {
        state.layout = parsed.layout;
        hasPersistedLayout = true;
      }
      if (typeof parsed?.splitPct?.horizontal === "number") {
        state.splitPct.horizontal = clampSplit(parsed.splitPct.horizontal);
      }
      if (typeof parsed?.splitPct?.vertical === "number") {
        state.splitPct.vertical = clampSplit(parsed.splitPct.vertical);
      }
    }
  } catch {
    // ignore invalid stored state
  }
  if (!hasPersistedLayout) {
    state.layout = guessInitialLayout();
  }
}

el.btnLayoutHorizontal.addEventListener("click", () => {
  state.layout = "horizontal";
  applyLayout();
});

el.btnLayoutVertical.addEventListener("click", () => {
  state.layout = "vertical";
  applyLayout();
});

let dragging = false;
el.splitter.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  dragging = true;
  el.splitter.setPointerCapture(e.pointerId);
  el.splitter.classList.add("dragging");
  document.body.classList.add("is-resizing");
  document.body.classList.toggle("is-resizing-vertical", state.layout === "vertical");
});

el.splitter.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const rect = el.workspace.getBoundingClientRect();
  const isVertical = state.layout === "vertical";
  const ratio = isVertical
    ? (e.clientY - rect.top) / rect.height
    : (e.clientX - rect.left) / rect.width;
  if (!Number.isFinite(ratio)) return;
  const pct = clampSplit(ratio * 100);
  state.splitPct[state.layout] = pct;
  el.paneEditor.style.flex = `0 0 ${pct}%`;
});

function stopSplitterDrag(e) {
  if (!dragging) return;
  dragging = false;
  if (e?.pointerId !== undefined && el.splitter.hasPointerCapture(e.pointerId)) {
    el.splitter.releasePointerCapture(e.pointerId);
  }
  el.splitter.classList.remove("dragging");
  document.body.classList.remove("is-resizing", "is-resizing-vertical");
  saveLayoutState();
}

el.splitter.addEventListener("pointerup", stopSplitterDrag);
el.splitter.addEventListener("pointercancel", stopSplitterDrag);

el.splitter.addEventListener("dblclick", () => {
  state.splitPct[state.layout] = DEFAULT_SPLIT[state.layout];
  applyLayout();
});

el.splitter.addEventListener("keydown", (e) => {
  const isVertical = state.layout === "vertical";
  const step = e.shiftKey ? 8 : 2;
  let delta = 0;
  if (!isVertical && e.key === "ArrowLeft") delta = -step;
  else if (!isVertical && e.key === "ArrowRight") delta = step;
  else if (isVertical && e.key === "ArrowUp") delta = -step;
  else if (isVertical && e.key === "ArrowDown") delta = step;
  else if (e.key === "Home" || e.key === "0") {
    e.preventDefault();
    state.splitPct[state.layout] = DEFAULT_SPLIT[state.layout];
    applyLayout();
    return;
  } else {
    return;
  }
  e.preventDefault();
  state.splitPct[state.layout] = clampSplit(state.splitPct[state.layout] + delta);
  applyLayout();
});

loadLayoutState();
applyLayout({ persist: false });

if (el.optSelect) {
  el.optSelect.addEventListener("change", () => {
    state.optLevel = el.optSelect.value;
    state.lastCompile = null;
    doCompile({ execute: state.activeTab === "output" });
  });
}
if (el.btnCompare) {
  el.btnCompare.addEventListener("click", () => {
    state.compareEnabled = !state.compareEnabled;
    el.btnCompare.classList.toggle("active", state.compareEnabled);
    el.btnCompare.setAttribute("aria-pressed", String(state.compareEnabled));
    if (el.compareSelectWrap) el.compareSelectWrap.hidden = !state.compareEnabled;
    if (state.compareEnabled && !isComparableTab(state.activeTab)) {
      // Switch to WGSL (for shaders) or WAT automatically so the user immediately sees the comparison
      const targetTabName = state.isShaderMode ? "wgsl" : "wat";
      const targetTab = el.tabs?.querySelector(`[data-tab="${targetTabName}"]`);
      if (targetTab) targetTab.click();
    } else {
      renderActiveTab();
    }
  });
}
if (el.compareSelect) {
  el.compareSelect.addEventListener("change", () => {
    state.compareLevel = el.compareSelect.value;
    if (state.compareEnabled) renderActiveTab();
  });
}

if (el.panelHelp) {
  for (const codeEl of el.panelHelp.querySelectorAll('code[data-lang="tess"]')) {
    codeEl.innerHTML = highlightTess(codeEl.textContent.trimEnd());
  }
}

function decodeBase64UrlUtf8(encoded) {
  try {
    const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch (_) {
    return null;
  }
}

// initialize editor from URL deep-link (?code= / ?example=), localStorage, or default example
const queryParams = new URLSearchParams(window.location.search);
const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
const deepCodeParam = queryParams.get("code") || hashParams.get("code");
const deepExampleParam = queryParams.get("example") || hashParams.get("example");
const decodedCode = deepCodeParam ? decodeBase64UrlUtf8(deepCodeParam) : null;
const deepExample = deepExampleParam ? EXAMPLES.find((x) => x.id === deepExampleParam) : null;

const savedSource = loadSavedSource();
let initialSource = EXAMPLES[0]?.code ?? "";
let persistInitial = true;
if (decodedCode !== null) {
  initialSource = decodedCode;
  persistInitial = false;
  const match = EXAMPLES.find((x) => x.code === decodedCode);
  if (match) el.exampleSelect.value = match.id;
  else el.exampleSelect.value = "";
} else if (deepExample) {
  initialSource = deepExample.code;
  persistInitial = false;
  el.exampleSelect.value = deepExample.id;
} else if (savedSource) {
  initialSource = savedSource;
  persistInitial = false;
  const match = EXAMPLES.find((x) => x.code === savedSource);
  if (match) el.exampleSelect.value = match.id;
}
setSource(initialSource, { persist: persistInitial });

// load tess.wasm
(async function init() {
  try {
    const compiler = await TessCompiler.load("./tess.wasm");
    state.compiler = compiler;
    const kb = (compiler.binarySize / 1024).toFixed(0);
    el.status.textContent = `Ready · ${kb} KiB`;
    el.status.className = "status-pill status-ready";
    el.btnRun.disabled = false;
    el.btnCheck.disabled = false;
    await doCompile({ execute: true });
  } catch (err) {
    el.status.textContent = "Failed to load tess.wasm";
    el.status.className = "status-pill status-error";
    el.emptyState.hidden = true;
    el.outputContent.hidden = false;
    addOutputCard(
      "Compiler Load Error",
      `${err.message || err}\n\nBuild and serve the site with \`tess build serve\` (or \`tess build\` and serve \`tess-out/site/\` over HTTP).`,
      "err"
    );
  }
})();
