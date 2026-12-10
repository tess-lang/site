#!/usr/bin/env node
// CommonMark + GFM Markdown-to-HTML and TOC renderer for tess-lang.dev
//
// Usage:
//   node build/render-markdown.mjs [--toc-depth <N>] [--playground-dir <dir>] [--json] [file1.md file2.md ...]
//
// When `--toc-depth <N>` (N > 0) is passed without `--json`, stdout emits:
//   <html_utf8>\0<toc_utf8>
// Otherwise stdout emits the rendered HTML (or JSON `{ html, toc }` with `--json`).
// When `--playground-dir <dir>` is passed, `tess` fences marked `output` or `preview`
// are compiled/executed at build time via `tess.wasm` (+ `naga.wasm` for shaders).

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import MarkdownIt from "markdown-it";

const NOPLAY_WORDS = new Set(["noplay", "snippet", "norun"]);
const PREVIEW_WORDS = new Set(["output", "preview"]);

function escapeAttr(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtml(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

function escapeScriptBody(s) {
  return s.replace(/<\/script/gi, "<\\/script");
}

export function makeSlug(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      out += String.fromCharCode(c + 32);
    } else if (
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 45 || // '-'
      c === 95    // '_'
    ) {
      out += text[i];
    } else if (c === 32) {
      out += "-";
    }
  }
  return out;
}

function inlinePlainText(inlineToken) {
  if (!inlineToken || !Array.isArray(inlineToken.children)) {
    return inlineToken?.content || "";
  }
  let out = "";
  for (const child of inlineToken.children) {
    if (child.type === "text" || child.type === "code_inline") {
      out += child.content;
    } else if (child.type === "softbreak" || child.type === "hardbreak") {
      out += " ";
    }
  }
  return out;
}

function parseFenceInfo(info) {
  const trimmed = (info || "").trim();
  if (!trimmed) return { lang: "", noplay: false, title: "", preview: false };
  const sepIdx = trimmed.search(/[\s,]/);
  const lang = sepIdx === -1 ? trimmed : trimmed.slice(0, sepIdx);
  let meta = sepIdx === -1 ? "" : trimmed.slice(sepIdx);
  let title = "";
  const titleMatch = meta.match(/(?:^|[\s,])title=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/);
  if (titleMatch) {
    title = titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? "";
    meta = meta.slice(0, titleMatch.index) + meta.slice(titleMatch.index + titleMatch[0].length);
  }
  const words = meta.split(/[\s,]+/).filter(Boolean);
  const noplay = words.some((w) => NOPLAY_WORDS.has(w));
  const preview = !noplay && words.some((w) => PREVIEW_WORDS.has(w));
  return { lang, noplay, title, preview };
}

function stripTrailingNewline(s) {
  return s.endsWith("\n") ? s.slice(0, -1) : s;
}

function createMarkdownRenderer() {
  const md = new MarkdownIt({
    html: true,
    linkify: false,
    typographer: false,
  });

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const { lang, noplay, title, preview } = parseFenceInfo(token.info);
    const body = stripTrailingNewline(token.content);
    let attrs = "";
    if (lang) attrs += ` data-lang="${escapeAttr(lang)}"`;
    if (title) attrs += ` data-title="${escapeAttr(title)}"`;
    if (noplay) attrs += ' data-noplay="true"';
    if (preview) attrs += ' data-preview="true"';
    return `<pre class="doc-code"><code${attrs}>${escapeHtml(body)}</code></pre>\n`;
  };

  md.renderer.rules.code_block = (tokens, idx) => {
    const body = stripTrailingNewline(tokens[idx].content);
    return `<pre class="doc-code"><code>${escapeHtml(body)}</code></pre>\n`;
  };

  md.renderer.rules.table_open = () => '<div class="doc-table-wrap"><table class="doc-table">\n';
  md.renderer.rules.table_close = () => "</table></div>\n";

  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet("href") || "";
    if (href.startsWith("http://") || href.startsWith("https://")) {
      token.attrSet("target", "_blank");
      token.attrSet("rel", "noopener noreferrer");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  return md;
}

const sharedMd = createMarkdownRenderer();

export function renderMarkdown(src, { tocDepth = 0 } = {}) {
  const env = {};
  const tokens = sharedMd.parse(src, env);
  const slugCounts = new Map();
  const tocItems = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== "heading_open") continue;

    const level = Number(tok.tag.slice(1));
    const inlineTok = tokens[i + 1];
    const plain = inlinePlainText(inlineTok);
    const base = makeSlug(plain);
    const prev = slugCounts.get(base);
    let slug;
    if (prev === undefined) {
      slugCounts.set(base, 0);
      slug = base;
    } else {
      const next = prev + 1;
      slugCounts.set(base, next);
      slug = `${base}-${next}`;
    }

    tok.attrSet("id", slug);

    if (tocDepth > 0 && level >= 2 && level <= tocDepth) {
      const tocChildren = (inlineTok?.children || []).filter(
        (c) => c.type !== "link_open" && c.type !== "link_close"
      );
      const labelHtml = sharedMd.renderer.renderInline(tocChildren, sharedMd.options, env);
      tocItems.push({ level, slug, labelHtml });
    }
  }

  const html = sharedMd.renderer.render(tokens, sharedMd.options, env);
  let toc = "";
  if (tocDepth > 0) {
    toc = '<ul class="toc-list">\n';
    for (const item of tocItems) {
      toc += `<li class="toc-item toc-h${item.level}"><a href="#${escapeAttr(item.slug)}">${item.labelHtml}</a></li>\n`;
    }
    toc += "</ul>\n";
  }

  return { html, toc };
}

const PREVIEW_FENCE_RE = /<pre class="doc-code"><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g;

export async function evaluatePreviews(html, { playgroundDir } = {}) {
  if (!playgroundDir) return html;

  const matches = [];
  for (const m of html.matchAll(PREVIEW_FENCE_RE)) {
    const attrs = m[1];
    if (/\bdata-lang="tess"/.test(attrs) && /\bdata-preview="true"/.test(attrs)) {
      const titleMatch = attrs.match(/\bdata-title="([^"]*)"/);
      matches.push({
        start: m.index,
        end: m.index + m[0].length,
        full: m[0],
        title: titleMatch ? decodeHtml(titleMatch[1]) : "snippet",
        source: decodeHtml(m[2]),
      });
    }
  }
  if (matches.length === 0) return html;

  const pgAbs = path.resolve(playgroundDir);
  const wasmPath = path.join(pgAbs, "tess.wasm");
  const runtimePath = path.join(pgAbs, "tess-runtime.js");
  if (!fs.existsSync(wasmPath) || !fs.existsSync(runtimePath)) {
    throw new Error(`Cannot evaluate Tess previews: missing tess.wasm or tess-runtime.js in ${pgAbs}`);
  }

  const { TessCompiler, runTessWasm } = await import(pathToFileURL(runtimePath).href);
  const compiler = await TessCompiler.load(fs.readFileSync(wasmPath));
  let naga = null;

  const loadNaga = async () => {
    if (naga) return naga;
    const nagaWasmPath = path.join(pgAbs, "naga.wasm");
    const nagaBridgePath = path.join(pgAbs, "naga-bridge.js");
    if (!fs.existsSync(nagaWasmPath) || !fs.existsSync(nagaBridgePath)) {
      throw new Error(`Cannot compile Tess shader preview: missing naga.wasm or naga-bridge.js in ${pgAbs}`);
    }
    const { NagaBridge } = await import(pathToFileURL(nagaBridgePath).href);
    naga = await NagaBridge.load(fs.readFileSync(nagaWasmPath));
    return naga;
  };

  let out = "";
  let cursor = 0;
  for (const item of matches) {
    out += html.slice(cursor, item.end);
    cursor = item.end;

    const comp = compiler.compile(item.source, { mirOpt: "full", optimizeEmitter: true });
    if (!comp.ok) {
      throw new Error(`Preview snippet '${item.title}' failed to compile:\n${comp.diagnosticsText}`);
    }

    const isShader =
      comp.meta?.target === "spirv32" ||
      (Array.isArray(comp.meta?.shaders) && comp.meta.shaders.length > 0);

    if (isShader) {
      const frag = comp.meta?.shaders?.find((s) => s.stage === "fragment");
      if (!frag) {
        throw new Error(`Shader preview '${item.title}' has no fragment stage entry point`);
      }
      const nagaBridge = await loadNaga();
      const glslRes = nagaBridge.spvToGlsl(comp.wasmBytes, "fragment", frag.name);
      if (!glslRes.ok || !glslRes.glsl) {
        throw new Error(`Shader preview '${item.title}' failed SPIR-V -> GLSL: ${glslRes.error}`);
      }
      const glslBody = escapeScriptBody(glslRes.glsl.trim());
      out +=
        `\n<div class="code-block-preview code-block-shader">` +
        `<div class="code-output-bar">` +
        `<span class="code-output-label"><span class="code-output-dot" aria-hidden="true"></span>Live Preview <span class="code-output-meta">· compiled from SPIR-V</span></span>` +
        `<div class="code-card-actions"><button type="button" class="code-action-btn shader-toggle-btn" aria-pressed="false">Pause</button></div>` +
        `</div>` +
        `<div class="code-shader-stage">` +
        `<canvas class="code-shader-canvas" aria-label="Live shader preview compiled from ${escapeAttr(item.title)}"></canvas>` +
        `<div class="code-shader-fallback" hidden>WebGL2 unavailable in this browser — open in the Playground to inspect the compiled SPIR-V and WGSL.</div>` +
        `</div>` +
        `<script type="x-shader/x-fragment" class="code-shader-glsl">\n${glslBody}\n</script>` +
        `</div>`;
    } else {
      const run = await runTessWasm(comp.wasmBytes, comp.meta);
      if (!run.ok) {
        throw new Error(`Preview snippet '${item.title}' failed to execute: ${run.stderr}`);
      }
      const stdout = stripTrailingNewline(run.stdout || "");
      out +=
        `\n<div class="code-block-preview code-block-output">` +
        `<div class="code-output-bar"><span class="code-output-label"><span class="code-output-dot" aria-hidden="true"></span>Output</span></div>` +
        `<pre class="code-output-pre">${escapeHtml(stdout)}</pre>` +
        `</div>`;
    }
  }
  out += html.slice(cursor);
  return out;
}

export async function renderMarkdownWithPreviews(src, { tocDepth = 0, playgroundDir = "" } = {}) {
  const result = renderMarkdown(src, { tocDepth });
  if (playgroundDir) {
    result.html = await evaluatePreviews(result.html, { playgroundDir });
  }
  return result;
}

async function runCli(argv) {
  let tocDepth = 0;
  let playgroundDir = "";
  let asJson = false;
  const files = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--toc-depth") {
      const val = argv[++i];
      if (val === undefined || !/^\d+$/.test(val)) {
        console.error("error: --toc-depth requires a non-negative integer");
        process.exit(2);
      }
      tocDepth = Number(val);
    } else if (arg === "--playground-dir") {
      const val = argv[++i];
      if (!val) {
        console.error("error: --playground-dir requires a directory path");
        process.exit(2);
      }
      playgroundDir = val;
    } else if (arg === "--json") {
      asJson = true;
    } else {
      files.push(arg);
    }
  }

  let src;
  if (files.length === 0) {
    src = fs.readFileSync(0, "utf8");
  } else {
    src = files.map((f) => fs.readFileSync(path.resolve(f), "utf8")).join("\n\n");
  }

  const result = await renderMarkdownWithPreviews(src, { tocDepth, playgroundDir });
  if (asJson) {
    process.stdout.write(JSON.stringify(result));
  } else if (tocDepth > 0) {
    process.stdout.write(`${result.html}\0${result.toc}`);
  } else {
    process.stdout.write(result.html);
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  await runCli(process.argv.slice(2));
}
