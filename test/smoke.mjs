#!/usr/bin/env node
// End-to-end smoke test for the unified tess-lang.dev static site & Playground bundle
//
// Usage:
//   node test/smoke.mjs <site_dir> [host_runtime_mjs]

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [, , siteDirArg, hostRuntimeArg] = process.argv;
if (!siteDirArg) {
  console.error("Usage: node test/smoke.mjs <site_dir> [host_runtime_mjs]");
  process.exit(2);
}

const siteDir = path.resolve(siteDirArg);
const playgroundDir = path.join(siteDir, "playground");
const wasmPath = path.join(playgroundDir, "tess.wasm");
const examplesPath = path.join(playgroundDir, "examples.js");
const nagaWasmPath = path.join(playgroundDir, "naga.wasm");
const wasmOptWasmPath = path.join(playgroundDir, "wasm-opt.wasm");
const spirvOptWasmPath = path.join(playgroundDir, "spirv-opt.wasm");

let failures = 0;

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  failures++;
}

if (!fs.existsSync(siteDir)) {
  fail(`generated site directory missing: ${siteDir}`);
  process.exit(1);
}

const runtimeUrl = pathToFileURL(path.join(playgroundDir, "tess-runtime.js")).href;
const nagaUrl = pathToFileURL(path.join(playgroundDir, "naga-bridge.js")).href;
const optUrl = pathToFileURL(path.join(playgroundDir, "opt-bridge.js")).href;
const watUrl = pathToFileURL(path.join(playgroundDir, "wasm2wat.js")).href;
const examplesUrl = pathToFileURL(examplesPath).href;

const { TessCompiler, runTessWasm, DumpStage, formatWasmInspection } = await import(runtimeUrl);
const { NagaBridge } = await import(nagaUrl);
const { OptBridge } = await import(optUrl);
const { wasm2wat } = await import(watUrl);
const { EXAMPLES } = await import(examplesUrl);

const wasmBytes = fs.readFileSync(wasmPath);
const compiler = await TessCompiler.load(wasmBytes);
const naga = fs.existsSync(nagaWasmPath) ? await NagaBridge.load(fs.readFileSync(nagaWasmPath)) : null;
const optBridge =
  fs.existsSync(wasmOptWasmPath) && fs.existsSync(spirvOptWasmPath)
    ? new OptBridge({
        wasmOptSource: fs.readFileSync(wasmOptWasmPath),
        spirvOptSource: fs.readFileSync(spirvOptWasmPath),
      })
    : null;

// 1. Verify all bundled Playground examples compile, dump all stages, disassemble cleanly, and execute
if (!Array.isArray(EXAMPLES) || EXAMPLES.length === 0) {
  fail("examples.js exported an empty EXAMPLES array");
}

for (const ex of EXAMPLES) {
  const comp = compiler.compile(ex.code);
  if (!comp.ok) {
    fail(`example '${ex.id}' failed to compile:\n${comp.diagnosticsText}`);
    continue;
  }
  if (!comp.wasmBytes || comp.wasmBytes.length < 8) {
    fail(`example '${ex.id}' emitted empty wasm binary`);
    continue;
  }

  const isShader = comp.meta?.target === "spirv32" || (Array.isArray(comp.meta?.shaders) && comp.meta.shaders.length > 0);
  for (const stage of Object.keys(DumpStage)) {
    if (stage === "spv" && !isShader) continue;
    const dump = compiler.dump(ex.code, stage);
    if (!dump.ok) {
      fail(`example '${ex.id}' failed dump(${stage}):\n${dump.diagnosticsText}`);
    } else if (!dump.text || dump.text.length === 0) {
      fail(`example '${ex.id}' produced empty dump(${stage})`);
    }
  }

  if (isShader) {
    if (!comp.spvText || !comp.spvText.includes("OpEntryPoint")) {
      fail(`shader example '${ex.id}' missing SPIR-V disassembly`);
    }
    if (naga) {
      const wgslRes = naga.spvToWgsl(comp.wasmBytes);
      if (!wgslRes.ok || !wgslRes.wgsl.includes("@")) {
        fail(`shader example '${ex.id}' failed Naga SPIR-V -> WGSL: ${wgslRes.error}`);
      }
    }
    continue;
  }

  let wat = "";
  try {
    wat = wasm2wat(comp.wasmBytes);
  } catch (err) {
    fail(`example '${ex.id}' wasm2wat threw: ${err?.message || err}`);
    continue;
  }
  if (!wat.startsWith("(module") || wat.includes("unknown opcode") || wat.includes("unknown 0xfc")) {
    fail(`example '${ex.id}' wasm2wat produced invalid or incomplete output`);
  }

  const run = await runTessWasm(comp.wasmBytes, comp.meta);
  if (!run.ok && !(ex.id === "generators" && run.wasmfxUnsupported)) {
    fail(`example '${ex.id}' failed to execute: ${run.stderr}`);
  } else if (run.ok && (ex.code.includes("console_log") || ex.code.includes("/io/stdout"))) {
    const out = typeof run.stdout === "string" ? run.stdout.trim() : "";
    if (out.length === 0) {
      fail(`example '${ex.id}' uses console output but produced empty stdout`);
    }
  }
}

// 2. Verify structured diagnostic reporting and LSP hover
const badComp = compiler.compile("public main = fun () -> I32. true");
if (badComp.ok) {
  fail("expected invalid program to fail compilation");
} else if (!badComp.meta || badComp.meta.ok !== false || !Array.isArray(badComp.meta.diagnostics) || badComp.meta.diagnostics.length === 0) {
  fail(`expected structured error diagnostics JSON, got: ${JSON.stringify(badComp.meta)}`);
}

const hoverSource = [
  ";;; adds two 32-bit integers",
  "add = fun a: I32, b: I32 -> I32. a + b",
  "",
  "public main = fun () -> I32.",
  "    /math/clamp (add 10 20) (I32 0) (I32 25)",
].join("\n");

const hoverLocal = compiler.hover(hoverSource, 4, 18); // `add` call on line 4
if (!hoverLocal || !hoverLocal.markdown.includes("add") || !hoverLocal.markdown.includes("I32") || !hoverLocal.markdown.includes("adds two 32-bit integers")) {
  fail(`expected hover on local 'add' with type and doc comment, got: ${JSON.stringify(hoverLocal)}`);
}

const hoverStdlib = compiler.hover(hoverSource, 4, 10); // `/math/clamp` on line 4
if (!hoverStdlib || !hoverStdlib.markdown.includes("clamp")) {
  fail(`expected hover on stdlib '/math/clamp', got: ${JSON.stringify(hoverStdlib)}`);
}

const hoverEmpty = compiler.hover(hoverSource, 2, 0); // blank line
if (hoverEmpty !== null) {
  fail(`expected null hover on blank line, got: ${JSON.stringify(hoverEmpty)}`);
}

// 3. Verify SPIR-V compilation via tess.wasm and SPIR-V -> WGSL/GLSL via naga.wasm + opt sidecars
const shaderSmokeSource = [
  "Uniforms = struct [/attr/std140] {",
  "    time: F32,",
  "    pad: F32,",
  "    resolution: vec 2 F32,",
  "}",
  "uniforms = shared 'Uniform [/attr/binding 0 0] Uniforms",
  "frag_coord = shared 'Input [/attr/builtin .fragCoord] (vec 4 F32)",
  "out_color = shared 'Output [/attr/location 0] (vec 4 F32)",
  "public fragMain = fun () -> () with [/attr/stage .fragment, /mem/Read 'Uniform, /mem/Read 'Input, /mem/Write 'Output].",
  "    u: Uniforms = uniforms",
  "    fc: vec 4 F32 = frag_coord",
  "    uv = /math/vec2 (fc[0] / u.resolution[0]) (fc[1] / u.resolution[1])",
  "    c = /math/sin (uv[0] * F32 6.28318 + u.time) * F32 0.5 + F32 0.5",
  "    out_color <- /math/vec4 c uv[1] (F32 0.5) (F32 1.0)",
].join("\n");

const spvComp = compiler.compile(shaderSmokeSource);
if (!spvComp.ok) {
  fail(`shader smoke compile failed:\n${spvComp.diagnosticsText}`);
} else {
  if (spvComp.meta?.target !== "spirv32" || !Array.isArray(spvComp.meta?.shaders) || spvComp.meta.shaders.length !== 1) {
    fail(`unexpected shader reflection metadata: ${JSON.stringify(spvComp.meta)}`);
  }
  if (!spvComp.spvText || !spvComp.spvText.includes("OpEntryPoint")) {
    fail("shader smoke compile did not return SPIR-V disassembly");
  }
  const spvInspect = formatWasmInspection(spvComp.wasmBytes, spvComp.meta);
  if (!spvInspect.includes("SPIR-V binary") || !spvInspect.includes("fragMain")) {
    fail(`formatWasmInspection failed to format SPIR-V binary: ${spvInspect.slice(0, 120)}`);
  }
  const spvRelComp = compiler.compile(shaderSmokeSource, { mirOpt: "full", optimizeEmitter: true, unchecked: true });
  if (!spvRelComp.ok || !spvRelComp.spvText || !spvRelComp.spvText.includes("OpEntryPoint")) {
    fail(`shader release-fast compile failed:\n${spvRelComp.diagnosticsText}`);
  }
  if (naga) {
    const wgslRes = naga.spvToWgsl(spvComp.wasmBytes);
    if (!wgslRes.ok || !wgslRes.wgsl.includes("@fragment")) {
      fail(`naga spvToWgsl failed: ${wgslRes.error}`);
    }
    const wgslRelRes = naga.spvToWgsl(spvRelComp.wasmBytes);
    if (!wgslRelRes.ok || !wgslRelRes.wgsl.includes("@fragment")) {
      fail(`naga spvToWgsl (release-fast) failed: ${wgslRelRes.error}`);
    }
    const glslRes = naga.spvToGlsl(spvComp.wasmBytes, "fragment", "fragMain");
    if (!glslRes.ok || !glslRes.glsl.includes("#version 300 es")) {
      fail(`naga spvToGlsl failed: ${glslRes.error}`);
    }
  }
  if (optBridge) {
    const spvOptRes = await optBridge.spirvOpt(spvRelComp.wasmBytes, "O");
    if (!spvOptRes.ok || spvOptRes.bytes.length === 0) {
      fail(`spirv-opt.wasm failed: ${spvOptRes.error}`);
    } else {
      const dis = compiler.disassembleSpv(spvOptRes.bytes);
      if (!dis || !dis.includes("OpEntryPoint")) {
        fail("tess_disasm_spv failed on spirv-opt.wasm output");
      }
      if (naga) {
        const wgslOptRes = naga.spvToWgsl(spvOptRes.bytes);
        if (!wgslOptRes.ok || !wgslOptRes.wgsl.includes("@fragment")) {
          fail(`naga spvToWgsl (spirv-opt.wasm) failed: ${wgslOptRes.error}`);
        }
      }
    }
    const fibComp = compiler.compile("public main = fun () -> I32. I32 42", { mirOpt: "full", optimizeEmitter: true });
    if (fibComp.ok) {
      const wasmOptRes = await optBridge.wasmOpt(fibComp.wasmBytes, "O2");
      if (!wasmOptRes.ok || wasmOptRes.bytes.length === 0) {
        fail(`wasm-opt.wasm failed: ${wasmOptRes.error}`);
      } else {
        const wat = wasm2wat(wasmOptRes.bytes);
        if (!wat.startsWith("(module")) {
          fail("wasm2wat failed on wasm-opt.wasm output");
        }
      }
    }
  }
}

// 4. Multi-memory imported regions + .tess-abi.json + JS hot-reload smoke test
{
  const hostRuntimePath = hostRuntimeArg
    ? path.resolve(hostRuntimeArg)
    : path.resolve(siteDir, "../../../tess/host/js/tess-runtime.mjs");
  const { TessHostInstance, readAbiManifest, EnvBuilder, HookRegistry, HookPhase } = await import(pathToFileURL(hostRuntimePath).href);
  const ecsV1 = `
Positions  = external "ecs"/"positions" [/attr/minPages 1] Region
Velocities = external "ecs"/"velocities" [/attr/minPages 1] Region

public tick = fun (pos: ptr Positions slice F32, vel: ptr Velocities slice F32, dt: F32) -> ()
  with [/mem/ReadWrite Positions, /mem/Read Velocities].
    i = local USize 0
    while i < pos.len.
      p = pos[i]
      v = vel[i]
      pos[i] <- p + v * dt
      i <- i + 1
`;
  const ecsV2 = `
Positions  = external "ecs"/"positions" [/attr/minPages 1] Region
Velocities = external "ecs"/"velocities" [/attr/minPages 1] Region

public tick = fun (pos: ptr Positions slice F32, vel: ptr Velocities slice F32, dt: F32) -> ()
  with [/mem/ReadWrite Positions, /mem/Read Velocities].
    i = local USize 0
    while i < pos.len.
      p = pos[i]
      v = vel[i]
      pos[i] <- p + v * dt * 2.0
      i <- i + 1
`;
  const c1 = compiler.compile(ecsV1);
  const abi1 = compiler.dump(ecsV1, "abi");
  const c2 = compiler.compile(ecsV2);
  const abi2 = compiler.dump(ecsV2, "abi");
  if (!c1.ok || !abi1.ok || !c2.ok || !abi2.ok) {
    fail(`multi-memory ECS compile/abi dump failed: ${c1.diagnosticsText || abi1.diagnosticsText}`);
  } else {
    const posMem = new WebAssembly.Memory({ initial: 1 });
    const velMem = new WebAssembly.Memory({ initial: 1 });
    const host = await TessHostInstance.create(c1.wasmBytes, abi1.text, {
      ecs: { positions: posMem, velocities: velMem },
    });
    const posView = host.memoryView("ecs", "positions", Float32Array, 2, 16);
    const velView = host.memoryView("ecs", "velocities", Float32Array, 2, 16);
    posView[0] = 1.0;
    posView[1] = 10.0;
    velView[0] = 2.0;
    velView[1] = -3.0;

    host.exports.tick(16, 2, 16, 2, 1.0);
    if (Math.abs(posView[0] - 3.0) > 1e-5 || Math.abs(posView[1] - 7.0) > 1e-5) {
      fail(`JS multi-memory v1 tick mismatch: got [${posView[0]}, ${posView[1]}]`);
    }

    await host.reload(c2.wasmBytes, abi2.text);
    host.exports.tick(16, 2, 16, 2, 1.0);
    if (Math.abs(posView[0] - 7.0) > 1e-5 || Math.abs(posView[1] - 1.0) > 1e-5) {
      fail(`JS multi-memory v2 hot-reload tick mismatch: got [${posView[0]}, ${posView[1]}]`);
    }
  }

  // 4b. Embedded tess.abi + EnvBuilder + re-entrant HookRegistry smoke test via tess.wasm
  const hookGuestSrc = `
Log = effect [/attr/abi "app.log"].
    info : fun msg: ptr $R slice U8 -> () with [/mem/Read R]

public around_inc = fun tok: U32, x: I32 -> I32 with [/ext/HookNext, Log].
    Log.info "hook"
    r = /ext/callNext I32 tok (x + 1)
    r * 2
`;
  const ch = compiler.compile(hookGuestSrc);
  if (!ch.ok) {
    fail(`Playground tess.wasm failed to compile /ext/HookNext guest: ${ch.diagnosticsText}`);
  } else {
    const abiEmb = readAbiManifest(ch.wasmBytes);
    if (!abiEmb || abiEmb.schema_version !== 2) {
      fail("Playground compiled guest missing Schema v2 embedded tess.abi section");
    } else {
      const seenLogs = [];
      const hooks = new HookRegistry();
      hooks.definePoint("smoke.inc", { input: "i32", output: "i32" });
      const eb = new EnvBuilder()
        .attachHooks(hooks)
        .provide("app.log", "info", (s) => seenLogs.push(s), { decodeStrings: true });
      const g = await eb.instantiate(ch.wasmBytes, { ownerId: 1 });
      hooks.registerWasm("smoke.inc", { ownerId: 1, phase: HookPhase.AROUND, guest: g, exportName: "around_inc" });
      const out = hooks.invoke("smoke.inc", (v) => v + 10, 5);
      // (5 + 1 + 10) * 2 = 32
      if (out !== 32 || seenLogs.length !== 1 || seenLogs[0] !== "hook") {
        fail(`Playground EnvBuilder+HookRegistry mismatch: out=${out}, logs=${JSON.stringify(seenLogs)}`);
      }
    }
  }
}

// 5. Unified static site validation (/, /walkthrough/, /docs/, /docs/spec/, /docs/build-guide/, /playground/, /license/)
{
  const requiredFiles = [
    "index.html",
    "favicon.ico",
    "favicon.svg",
    "logo.svg",
    "walkthrough/index.html",
    "docs/index.html",
    "docs/spec/index.html",
    "docs/build-guide/index.html",
    "docs/from-c/index.html",
    "docs/from-zig/index.html",
    "docs/from-rust/index.html",
    "docs/base/index.html",
    "docs/base/prelude/index.html",
    "docs/base/mem/index.html",
    "docs/base/comptime/index.html",
    "docs/base/markdown/index.html",
    "docs/grout/index.html",
    "docs/grout/reference/index.html",
    "docs/grout/api/index.html",
    "docs/grout/api/ecs/index.html",
    "docs/grout/api/host/index.html",
    "docs/mica/api/index.html",
    "docs/granite/api/index.html",
    "search/index.html",
    "search/duckducktess.wasm",
    "search/search-index.json",
    "playground/index.html",
    "license/index.html",
    "ai-usage/index.html",
    "playground/tess.wasm",
    "playground/examples.js",
    "playground/app.js",
    "assets/base.css",
    "assets/site.css",
    "assets/playground.css",
    "assets/search.css",
    "assets/duckducktess.js",
    "assets/search-ui.js",
    "assets/highlight.js",
    "assets/site.js",
    "assets/logo.svg",
    "LICENSE",
    "_headers",
  ];
  for (const rel of requiredFiles) {
    const full = path.join(siteDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      fail(`missing or empty site artifact: ${rel}`);
    }
  }

  const htmlPages = [
    "index.html",
    "walkthrough/index.html",
    "docs/index.html",
    "docs/spec/index.html",
    "docs/build-guide/index.html",
    "docs/from-c/index.html",
    "docs/from-zig/index.html",
    "docs/from-rust/index.html",
    "docs/base/index.html",
    "docs/grout/index.html",
    "docs/grout/reference/index.html",
    "docs/grout/api/index.html",
    "playground/index.html",
    "license/index.html",
    "ai-usage/index.html",
  ];
  const stdHtmlRoot = path.join(siteDir, "docs", "base");
  if (fs.existsSync(stdHtmlRoot)) {
    for (const ent of fs.readdirSync(stdHtmlRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && fs.existsSync(path.join(stdHtmlRoot, ent.name, "index.html"))) {
        htmlPages.push(`docs/base/${ent.name}/index.html`);
      }
    }
  }
  const groutApiHtmlRoot = path.join(siteDir, "docs", "grout", "api");
  if (fs.existsSync(groutApiHtmlRoot)) {
    for (const ent of fs.readdirSync(groutApiHtmlRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && fs.existsSync(path.join(groutApiHtmlRoot, ent.name, "index.html"))) {
        htmlPages.push(`docs/grout/api/${ent.name}/index.html`);
      }
    }
  }
  const pageHtml = new Map();
  const pageIds = new Map();
  for (const rel of htmlPages) {
    const full = path.join(siteDir, rel);
    if (!fs.existsSync(full)) continue;
    const html = fs.readFileSync(full, "utf8");
    pageHtml.set(rel, html);
    pageIds.set(rel, new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])));
  }

  // Verify unified header across every page, Help panel in Playground, and viewable License page
  for (const [rel, html] of pageHtml.entries()) {
    if (!html.includes('class="site-header"')) {
      fail(`${rel} is missing the unified .site-header`);
    }
    if (!html.includes('class="brand-mark"') || !html.includes('class="brand-name"')) {
      fail(`${rel} is missing styled brand mark/name spans`);
    }
  }
  const pgHtml = pageHtml.get("playground/index.html") || "";
  if (!pgHtml.includes("Playground Help")) {
    fail("playground/index.html is missing the build-time rendered Playground Help section");
  }
  const licHtml = pageHtml.get("license/index.html") || "";
  if (!licHtml.includes("Tess Developers")) {
    fail("license/index.html is missing the rendered LICENSE text");
  }
  const aiHtml = pageHtml.get("ai-usage/index.html") || "";
  if (!aiHtml.includes("AI:W")) {
    fail("ai-usage/index.html is missing the rendered AI Usage text");
  }
  const homeHtml = pageHtml.get("index.html") || "";
  if (!homeHtml.includes('data-title="regions_and_slices.tess"')) {
    fail("index.html is missing fence data-title metadata rendered from landing.md");
  }
  for (const expectedOut of ["total = 132", "aborted on negative input", "meters = 50", "classify 18 = 30"]) {
    if (!homeHtml.includes(expectedOut)) {
      fail(`index.html is missing pre-evaluated console output: ${expectedOut}`);
    }
  }
  if (!homeHtml.includes('class="code-block-preview code-block-shader"') || !homeHtml.includes("#version 300 es")) {
    fail("index.html is missing precompiled WebGL2 shader preview for wave_shader.tess");
  }

  const decodeEntities = (s) =>
    s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

  // Compile every runnable `<code ... data-lang="tess">` block on landing, walkthrough, and quick reference pages
  for (const snippetPage of ["index.html", "walkthrough/index.html", "docs/index.html"]) {
    const html = pageHtml.get(snippetPage) || "";
    const pageSnippets = [...html.matchAll(/<code([^>]*)>([\s\S]*?)<\/code>/g)]
      .filter((m) => /\bdata-lang="tess"/.test(m[1]) && !/\bdata-noplay="true"/.test(m[1]))
      .map((m) => decodeEntities(m[2]));
    if (pageSnippets.length === 0) {
      fail(`no Tess code snippets found in ${snippetPage}`);
    }
    for (let i = 0; i < pageSnippets.length; i++) {
      const comp = compiler.compile(pageSnippets[i]);
      if (!comp.ok) {
        fail(`Tess snippet #${i + 1} in ${snippetPage} failed to compile:\n${comp.diagnosticsText}`);
      }
    }
  }

  // Verify required spec anchor slugs preserved for compiler diagnostics / REPL docs
  const specIdsSet = pageIds.get("docs/spec/index.html");
  if (specIdsSet) {
    for (const reqId of ["interactive-repl-tess-repl", "line-editing--terminal-ui"]) {
      if (!specIdsSet.has(reqId)) {
        fail(`docs/spec/index.html missing preserved anchor id="${reqId}"`);
      }
    }
  }

  // Validate all relative href/src links, ?example=<id> queries, and #anchor fragments
  const exampleIds = new Set(EXAMPLES.map((ex) => ex.id));
  for (const [rel, html] of pageHtml.entries()) {
    const pageFull = path.join(siteDir, rel);
    const baseDir = path.dirname(pageFull);
    for (const m of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      const rawTarget = m[1];
      if (
        rawTarget.startsWith("http://") ||
        rawTarget.startsWith("https://") ||
        rawTarget.startsWith("mailto:") ||
        rawTarget.startsWith("data:") ||
        rawTarget.startsWith("javascript:")
      ) {
        continue;
      }
      const [pathAndQuery, frag] = rawTarget.split("#", 2);
      const [pathPart, queryPart] = pathAndQuery.split("?", 2);
      if (queryPart) {
        const qp = new URLSearchParams(queryPart);
        const exId = qp.get("example");
        if (exId && !exampleIds.has(exId)) {
          fail(`broken ?example=${exId} link '${rawTarget}' in ${rel}`);
        }
      }

      let targetRel = rel;
      if (pathPart) {
        let resolved = path.resolve(baseDir, pathPart);
        if (pathPart.endsWith("/") || (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory())) {
          resolved = path.join(resolved, "index.html");
        }
        if (!resolved.startsWith(siteDir + path.sep) && resolved !== siteDir) {
          fail(`relative link escapes site root: '${rawTarget}' in ${rel}`);
          continue;
        }
        if (!fs.existsSync(resolved)) {
          fail(`broken relative asset/page link '${rawTarget}' in ${rel}`);
          continue;
        }
        targetRel = path.relative(siteDir, resolved).split(path.sep).join("/");
      }

      if (frag && pageIds.has(targetRel)) {
        if (!pageIds.get(targetRel).has(frag)) {
          fail(`broken anchor '#${frag}' in link '${rawTarget}' from ${rel}`);
        }
      }
    }
  }

  // Verify tessup install scripts are bundled at site root and point to tess-lang/tessup & tess-lang/tess
  for (const scriptName of ["install.sh", "install.ps1"]) {
    const scriptPath = path.join(siteDir, scriptName);
    if (!fs.existsSync(scriptPath)) {
      fail(`missing required installer script in site root: ${scriptName}`);
    } else {
      const text = fs.readFileSync(scriptPath, "utf8");
      if (!text.includes("tess-lang/tessup") || !text.includes("tess-lang/tess")) {
        fail(`${scriptName} must reference tess-lang/tessup and tess-lang/tess`);
      }
    }
  }
}

// 6. DuckDuckTess freestanding Wasm search engine + JS API + URL/anchor verification
{
  const ddtUrl = pathToFileURL(path.join(siteDir, "assets", "duckducktess.js")).href;
  const { DuckDuckTess } = await import(ddtUrl);
  const ddtWasm = fs.readFileSync(path.join(siteDir, "search", "duckducktess.wasm"));
  const ddtIdx = fs.readFileSync(path.join(siteDir, "search", "search-index.json"));
  const ddt = await DuckDuckTess.load({ wasmBytes: ddtWasm, indexBytes: ddtIdx });

  if (ddt.entryCount() < 1000) {
    fail(`duckducktess indexed unexpectedly few entries: ${ddt.entryCount()}`);
  }

  // Structural type + capability region + effect unification
  const rRead = ddt.search("ptr $R slice U8 -> ... with [/mem/Read R]", { limit: 30 });
  if (rRead.mode !== "type" || rRead.hits.length < 5) {
    fail(`duckducktess region+effect query failed: ${JSON.stringify(rRead).slice(0, 200)}`);
  }

  const rParse = ddt.search("str $R -> U64", { limit: 15 });
  if (!rParse.hits.some((h) => h.name === "parseU64")) {
    fail(`duckducktess 'str $R -> U64' did not return parseU64`);
  }

  const rMethod = ddt.search("ArrayList $R $T, $T -> ()", { limit: 10 });
  if (!rMethod.hits.some((h) => h.parent === "ArrayList" && h.name === "append")) {
    fail(`duckducktess 'ArrayList $R $T, $T -> ()' did not return ArrayList.append`);
  }

  const rTransmute = ddt.search("with [/unsafe/Transmute]", { limit: 15 });
  if (rTransmute.mode !== "effect" || rTransmute.hits.length === 0) {
    fail(`duckducktess effect-only query 'with [/unsafe/Transmute]' returned no hits`);
  }

  // Verify all 6 ecosystem packages are indexed and resolve cleanly
  for (const [pkg, q] of [
    ["base", "ArrayList"],
    ["grout", "World"],
    ["slate", "UiContext"],
    ["mica", "encode"],
    ["granite", "compileModule"],
    ["mosaic", "TlsfAllocator"],
  ]) {
    const rp = ddt.search(q, { pkg, limit: 5 });
    if (!rp.hits || rp.hits.length === 0) {
      fail(`duckducktess missing hits for pkg=${pkg} query='${q}'`);
      continue;
    }
    const top = rp.hits[0];
    if (pkg === "mosaic") {
      if (!top.url.startsWith("https://mosaic-engine.dev/api/")) {
        fail(`mosaic search result URL should point to mosaic-engine.dev/api/, got: ${top.url}`);
      }
    } else if (top.url.startsWith("/")) {
      const [urlPath, frag] = top.url.slice(1).split("#", 2);
      const htmlPath = path.join(siteDir, urlPath, "index.html");
      if (!fs.existsSync(htmlPath)) {
        fail(`duckducktess result URL target missing: ${top.url} (${htmlPath})`);
      } else if (frag) {
        const html = fs.readFileSync(htmlPath, "utf8");
        if (!html.includes(`id="${frag}"`)) {
          fail(`duckducktess result anchor missing: ${top.url}`);
        }
      }
    }
  }
}

if (failures > 0) {
  console.error(`Site smoke test failed with ${failures} error(s).`);
  process.exit(1);
}
