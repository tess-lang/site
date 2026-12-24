import { DuckDuckTess } from "./duckducktess.js";
import { highlightTess } from "./highlight.js";

const inputEl = document.getElementById("ddt-input");
const clearBtn = document.getElementById("ddt-clear");
const statusEl = document.getElementById("ddt-status");
const metaEl = document.getElementById("ddt-meta");
const resultsEl = document.getElementById("ddt-results");
const pkgBtns = [...document.querySelectorAll("[data-ddt-pkg]")];
const kindBtns = [...document.querySelectorAll("[data-ddt-kind]")];
const exampleChips = [...document.querySelectorAll("[data-ddt-example]")];

const rootPrefix = document.body.dataset.siteRoot || "../";
const searchBase = `${rootPrefix}search/`;

let engine = null;
let activePkg = "";
let activeKind = "";
let selectedIdx = -1;
let currentHits = [];

function resolveHitUrl(url) {
  if (!url) return "#";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith("/")) return `${rootPrefix}${url.slice(1)}`;
  return url;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatSummary(s) {
  // Render inline backticks in doc summaries cleanly.
  return escapeHtml(s || "").replace(/`([^`]+)`/g, "<code>$1</code>");
}

function syncUrl() {
  const params = new URLSearchParams();
  const q = inputEl.value.trim();
  if (q) params.set("q", q);
  if (activePkg) params.set("pkg", activePkg);
  if (activeKind) params.set("kind", activeKind);
  const qs = params.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, "", next);
}

function updateFilterUi() {
  for (const b of pkgBtns) {
    b.classList.toggle("active", (b.dataset.ddtPkg || "") === activePkg);
  }
  for (const b of kindBtns) {
    b.classList.toggle("active", (b.dataset.ddtKind || "") === activeKind);
  }
}

function renderSelection() {
  const cards = resultsEl.querySelectorAll(".ddt-card");
  cards.forEach((c, idx) => {
    c.classList.toggle("selected", idx === selectedIdx);
    if (idx === selectedIdx) {
      c.scrollIntoView({ block: "nearest" });
    }
  });
}

function renderResults(res) {
  currentHits = res.hits || [];
  selectedIdx = currentHits.length > 0 ? 0 : -1;

  const q = inputEl.value.trim();
  clearBtn.hidden = q.length === 0;

  if (!q && !activePkg && !activeKind) {
    metaEl.textContent = `Ready · ${res.indexed.toLocaleString()} indexed items across base, grout, slate, mica, granite, and mosaic`;
    resultsEl.innerHTML = `<div class="ddt-empty">Type a symbol name, Tess type signature, capability region, or effect row above — or click one of the example queries.</div>`;
    return;
  }

  const modeLabel = res.mode === "type" ? "type unification"
    : res.mode === "effect" ? "effect row"
    : res.mode === "hybrid" ? "name + type/effect"
    : res.mode === "name" ? "fuzzy name & docs"
    : "filtered";
  const ms = typeof res.elapsedMs === "number" ? `${res.elapsedMs.toFixed(1)} ms` : "";
  metaEl.textContent = `${res.total.toLocaleString()} match${res.total === 1 ? "" : "es"} · ${modeLabel}${ms ? ` · ${ms}` : ""}`;

  if (currentHits.length === 0) {
    resultsEl.innerHTML = `<div class="ddt-empty">No matches for <code>${escapeHtml(q || `${activePkg} ${activeKind}`.trim())}</code>. Try relaxing a concrete type to <code>$T</code>, widening a region to <code>$R</code>, or using <code>...</code> for open return types.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  currentHits.forEach((hit, idx) => {
    const a = document.createElement("a");
    const href = resolveHitUrl(hit.url);
    a.className = idx === 0 ? "ddt-card selected" : "ddt-card";
    a.href = href;
    if (href.startsWith("http://") || href.startsWith("https://")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }

    const displayName = hit.parent ? `${hit.parent}.${hit.name}` : hit.name;
    const pkgCls = `ddt-badge ddt-badge-pkg-${escapeHtml(hit.pkg)}`;
    const sigHtml = hit.sig ? highlightTess(hit.sig) : "";

    a.innerHTML = `
      <div class="ddt-card-head">
        <div class="ddt-card-title">
          <span class="ddt-symbol">${escapeHtml(displayName)}</span>
          <span class="ddt-module">${escapeHtml(hit.module)}</span>
        </div>
        <div class="ddt-badges">
          <span class="${pkgCls}">${escapeHtml(hit.pkg)}</span>
          <span class="ddt-badge">${escapeHtml(hit.kind)}</span>
          <span class="ddt-badge ddt-badge-reason">${escapeHtml(hit.reason)}</span>
        </div>
      </div>
      ${sigHtml ? `<pre class="ddt-sig"><code>${sigHtml}</code></pre>` : ""}
      ${hit.summary ? `<p class="ddt-summary">${formatSummary(hit.summary)}</p>` : ""}
    `;
    frag.appendChild(a);
  });

  resultsEl.innerHTML = "";
  resultsEl.appendChild(frag);
}

function runSearch() {
  if (!engine) return;
  syncUrl();
  const q = inputEl.value.trim();
  const res = engine.search(q, { pkg: activePkg, kind: activeKind, limit: 60 });
  renderResults(res);
}

let debounceTimer = null;
function scheduleSearch() {
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runSearch();
  }, 40);
}

inputEl.addEventListener("input", scheduleSearch);
clearBtn.addEventListener("click", () => {
  inputEl.value = "";
  inputEl.focus();
  runSearch();
});

for (const b of pkgBtns) {
  b.addEventListener("click", () => {
    activePkg = b.dataset.ddtPkg || "";
    updateFilterUi();
    runSearch();
  });
}

for (const b of kindBtns) {
  b.addEventListener("click", () => {
    activeKind = b.dataset.ddtKind || "";
    updateFilterUi();
    runSearch();
  });
}

for (const chip of exampleChips) {
  chip.addEventListener("click", () => {
    inputEl.value = chip.dataset.ddtExample || "";
    activePkg = "";
    activeKind = "";
    updateFilterUi();
    inputEl.focus();
    runSearch();
  });
}

document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== inputEl && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const tag = document.activeElement?.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") {
      e.preventDefault();
      inputEl.focus();
      inputEl.select();
    }
    return;
  }
  if (e.key === "ArrowDown" && currentHits.length > 0) {
    e.preventDefault();
    selectedIdx = (selectedIdx + 1) % currentHits.length;
    renderSelection();
  } else if (e.key === "ArrowUp" && currentHits.length > 0) {
    e.preventDefault();
    selectedIdx = (selectedIdx - 1 + currentHits.length) % currentHits.length;
    renderSelection();
  } else if (e.key === "Enter" && document.activeElement === inputEl && selectedIdx >= 0 && selectedIdx < currentHits.length) {
    const cards = resultsEl.querySelectorAll(".ddt-card");
    const target = cards[selectedIdx];
    if (target) {
      e.preventDefault();
      target.click();
    }
  } else if (e.key === "Escape" && document.activeElement === inputEl) {
    inputEl.value = "";
    runSearch();
  }
});

// Hydrate initial state from URL parameters
const initParams = new URLSearchParams(window.location.search);
if (initParams.has("q")) inputEl.value = initParams.get("q") || "";
if (initParams.has("pkg")) activePkg = initParams.get("pkg") || "";
if (initParams.has("kind")) activeKind = initParams.get("kind") || "";
updateFilterUi();

DuckDuckTess.loadShared(searchBase)
  .then((inst) => {
    engine = inst;
    const kb = (inst.binarySize / 1024).toFixed(0);
    statusEl.textContent = `${inst.entryCount().toLocaleString()} symbols · duckducktess.wasm (${kb} KB)`;
    runSearch();
  })
  .catch((err) => {
    statusEl.textContent = "Failed to load search engine";
    resultsEl.innerHTML = `<div class="ddt-empty">Error loading DuckDuckTess: <code>${escapeHtml(err?.message || err)}</code></div>`;
  });
