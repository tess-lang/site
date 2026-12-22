// Live interactive Slate SDF UI demo runner for tess-lang.dev (`/docs/slate/demo/`).
// Runs `ui_demo_mod.wasm` (with bundled IBM Plex Sans) on WebGPU, falling back automatically to WebGL2.

import { TessWebHost } from "./web_host.mjs";

const statusBadge = document.getElementById("slate-status");
const errorBanner = document.getElementById("slate-error");
const statQuads = document.getElementById("slate-quads");
const statBatches = document.getElementById("slate-batches");
const statClicks = document.getElementById("slate-clicks");
const statFps = document.getElementById("slate-fps");
const shaderLabel = document.getElementById("slate-shader-label");
const shaderCode = document.getElementById("slate-shader-code");
const btnAuto = document.getElementById("slate-backend-auto");
const btnGl = document.getElementById("slate-backend-webgl2");

function showError(msg) {
  if (statusBadge) {
    statusBadge.textContent = "Error";
    statusBadge.dataset.state = "err";
  }
  if (errorBanner) {
    errorBanner.textContent = msg;
    errorBanner.hidden = false;
  }
}

async function initGraphics(targetCanvas, forceWebGl2) {
  if (!forceWebGl2 && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const device = await adapter.requestDevice();
        device.addEventListener("uncapturederror", (e) => {
          showError(`WebGPU error: ${e?.error?.message ?? String(e?.error)}`);
        });
        const context = targetCanvas.getContext("webgpu");
        if (context) {
          const surfaceFormat = navigator.gpu.getPreferredCanvasFormat();
          context.configure({ device, format: surfaceFormat, alphaMode: "premultiplied" });
          return { backend: "webgpu", device, context, gl: null, surfaceFormat };
        }
      }
    } catch (_) {
      // Fall through cleanly to WebGL2.
    }
  }
  const gl = targetCanvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) {
    throw new Error("Neither WebGPU nor WebGL2 is available in this browser.");
  }
  return { backend: "webgl2", device: null, context: null, gl, surfaceFormat: "rgba8unorm" };
}

let activeHost = null;
let rafId = 0;

async function boot(forceWebGl2) {
  if (rafId) cancelAnimationFrame(rafId);
  if (activeHost) {
    activeHost.unload();
    activeHost = null;
  }
  if (errorBanner) errorBanner.hidden = true;

  // Replace canvas element when switching graphics context type (`webgpu` <-> `webgl2`).
  const curCanvas = document.getElementById("slate-canvas");
  const parent = curCanvas?.parentElement;
  if (!curCanvas || !parent) {
    showError("Slate canvas mount point not found.");
    return;
  }
  const freshCanvas = document.createElement("canvas");
  freshCanvas.id = "slate-canvas";
  freshCanvas.width = 960;
  freshCanvas.height = 540;
  parent.replaceChild(freshCanvas, curCanvas);

  try {
    const gfx = await initGraphics(freshCanvas, forceWebGl2);
    if (btnAuto && btnGl) {
      btnAuto.classList.toggle("active", !forceWebGl2);
      btnGl.classList.toggle("active", forceWebGl2);
    }

    const host = await TessWebHost.create({
      nagaUrlOrBytes: "./naga.wasm",
      backend: gfx.backend,
      device: gfx.device,
      context: gfx.context,
      gl: gfx.gl,
      surfaceFormat: gfx.surfaceFormat,
      canvas: freshCanvas,
    });
    activeHost = host;

    await host.loadMod("./ui_demo_mod.wasm", { ownerId: 202, depRank: 0 });

    const sh = host.embeddedShaders[0];
    if (sh && shaderCode) {
      if (gfx.backend === "webgl2") {
        if (shaderLabel) shaderLabel.textContent = "Translated GLSL ES 300 (SPIR-V → naga.wasm)";
        shaderCode.textContent = host.glslByShader.get(sh.name) ?? "";
      } else {
        if (shaderLabel) shaderLabel.textContent = "Translated WGSL (SPIR-V → naga.wasm)";
        shaderCode.textContent = host.wgslByShader.get(sh.name) ?? "";
      }
    }

    if (statusBadge) {
      statusBadge.textContent =
        gfx.backend === "webgl2" ? "WebGL2 Live" : `WebGPU Live (${gfx.surfaceFormat})`;
      statusBadge.dataset.state = "ok";
    }

    let lastTs = performance.now();
    let elapsed = 0;
    let fpsFrames = 0;
    let fpsStart = lastTs;

    function frame(ts) {
      if (activeHost !== host) return;
      const dt = Math.min(0.1, Math.max(0.0001, (ts - lastTs) / 1000));
      lastTs = ts;
      elapsed += dt;

      const quads = host.stepFrame(dt, elapsed);
      const batches =
        typeof host.guest?.exports?.ui_batch_count === "function"
          ? host.guest.exports.ui_batch_count() >>> 0
          : 0;
      const clicks =
        typeof host.guest?.exports?.ui_click_count === "function"
          ? host.guest.exports.ui_click_count() >>> 0
          : 0;

      if (statQuads) statQuads.textContent = String(quads);
      if (statBatches) statBatches.textContent = String(batches);
      if (statClicks) statClicks.textContent = String(clicks);

      fpsFrames += 1;
      if (ts - fpsStart >= 500) {
        const fps = Math.round((fpsFrames * 1000) / (ts - fpsStart));
        if (statFps) statFps.textContent = `${fps} fps · ${host.window.fbWidth}×${host.window.fbHeight}`;
        fpsFrames = 0;
        fpsStart = ts;
      }

      if (!host.window.shouldClose) {
        rafId = requestAnimationFrame(frame);
      }
    }
    rafId = requestAnimationFrame(frame);
  } catch (err) {
    showError(err?.stack || err?.message || String(err));
  }
}

const params = new URLSearchParams(location.search);
const initialForceGl = params.get("backend") === "webgl2";
btnAuto?.addEventListener("click", () => boot(false));
btnGl?.addEventListener("click", () => boot(true));
boot(initialForceGl);
