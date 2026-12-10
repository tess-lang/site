// Live 60fps WebGPU (with WebGL2 fallback) shader runner for the Tess Playground.
// Translates Tess-emitted SPIR-V binaries to WGSL (or GLSL ES 300) via `naga.wasm`.

import { NagaBridge } from "./naga-bridge.js";

const FULLSCREEN_VERT_WGSL = `
@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  return vec4<f32>(pos[vid], 0.0, 1.0);
}
`;

const COMPUTE_BLIT_WGSL = `
struct Uniforms {
  time: f32,
  frame: u32,
  resolution: vec2<f32>,
  mouse: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> pixels: array<vec4<f32>>;

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  return vec4<f32>(pos[vid], 0.0, 1.0);
}

@fragment
fn fs_main(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let w = u32(max(1.0, u.resolution.x));
  let h = u32(max(1.0, u.resolution.y));
  let x = min(u32(fc.x), w - 1u);
  let y = min(u32(fc.y), h - 1u);
  return pixels[y * w + x];
}
`;

const FULLSCREEN_VERT_GLSL = `#version 300 es
precision highp float;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
}
`;

export class TessShaderRunner {
  constructor(canvas, { onStats, onError } = {}) {
    this.canvas = canvas;
    this.onStats = onStats || (() => {});
    this.onError = onError || (() => {});

    this.naga = null;
    this.nagaPromise = null;
    this.device = null;
    this.context = null;
    this.format = null;
    this.backend = "none";
    this.webgpuUnavailableReason = "";

    this.rafId = null;
    this.paused = false;
    this.startTime = 0;
    this.elapsedBeforePause = 0;
    this.frame = 0;
    this.fpsFrames = 0;
    this.fpsLast = 0;
    this.mouse = [0, 0, 0, 0];

    this.lastWgsl = "";
    this.uniformBuffer = null;
    this.storageBuffer = null;
    this.storageSize = 0;
    this.renderPipeline = null;
    this.computePipeline = null;
    this.blitPipeline = null;
    this.bindGroup = null;
    this.blitBindGroup = null;
    this.mode = null;
    this.workgroupSize = [8, 8, 1];

    // WebGL2 fallback state
    this.gl = null;
    this.glProgram = null;
    this.glUbo = null;

    this._bindMouse();
  }

  _bindMouse() {
    if (!this.canvas) return;
    const update = (e, down) => {
      const r = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const x = (e.clientX - r.left) * dpr;
      const y = (e.clientY - r.top) * dpr;
      this.mouse[0] = x;
      this.mouse[1] = y;
      if (down) {
        this.mouse[2] = x;
        this.mouse[3] = y;
      }
    };
    this.canvas.addEventListener("pointermove", (e) => update(e, e.buttons > 0));
    this.canvas.addEventListener("pointerdown", (e) => update(e, true));
  }

  async ensureNaga() {
    if (this.naga) return this.naga;
    if (!this.nagaPromise) {
      this.nagaPromise = NagaBridge.load("./naga.wasm").then((bridge) => {
        this.naga = bridge;
        return bridge;
      });
    }
    return this.nagaPromise;
  }

  async translateWgsl(spvBytes) {
    const naga = await this.ensureNaga();
    const res = naga.spvToWgsl(spvBytes);
    if (res.ok) this.lastWgsl = res.wgsl;
    return res;
  }

  async _initWebGpu() {
    if (this.device) return true;
    if (!navigator.gpu) {
      this.webgpuUnavailableReason = "navigator.gpu is not available in this browser (try Chrome/Edge, or enable WebGPU in browser flags).";
      return false;
    }
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) {
        this.webgpuUnavailableReason = "navigator.gpu.requestAdapter() returned null (no WebGPU GPU adapter available).";
        return false;
      }
      this.device = await adapter.requestDevice();
      this.device.addEventListener("uncapturederror", (e) => {
        const msg = e?.error?.message || String(e?.error || "Unknown WebGPU error");
        this.stop();
        this.onError(`WebGPU uncaptured error:\n${msg}`);
      });
      this.context = this.canvas.getContext("webgpu");
      if (!this.context) {
        this.device = null;
        this.webgpuUnavailableReason = "canvas.getContext('webgpu') returned null.";
        return false;
      }
      this.format = navigator.gpu.getPreferredCanvasFormat();
      this.context.configure({
        device: this.device,
        format: this.format,
        alphaMode: "premultiplied",
      });
      this.uniformBuffer = this.device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.backend = "WebGPU";
      this.webgpuUnavailableReason = "";
      return true;
    } catch (err) {
      this.device = null;
      this.webgpuUnavailableReason = `WebGPU initialization failed: ${err?.message || err}`;
      return false;
    }
  }

  _syncCanvasSize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(64, Math.floor((rect.width || 640) * dpr));
    const h = Math.max(64, Math.floor((rect.height || 360) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      return true;
    }
    return false;
  }

  _ensureComputeStorageBuffer(w, h) {
    const needed = Math.max(256, w * h * 16);
    if (this.storageBuffer && this.storageSize >= needed) return false;
    if (this.storageBuffer) this.storageBuffer.destroy();
    this.storageBuffer = this.device.createBuffer({
      size: needed,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.storageSize = needed;
    return true;
  }

  async start(spvBytes, meta) {
    this.stop();
    const naga = await this.ensureNaga();
    const shaders = meta?.shaders ?? [];
    const vertEntry = shaders.find((s) => s.stage === "vertex");
    const fragEntry = shaders.find((s) => s.stage === "fragment");
    const compEntry = shaders.find((s) => s.stage === "compute");

    const wgslRes = naga.spvToWgsl(spvBytes);
    if (!wgslRes.ok) {
      this.onError(`Naga SPIR-V -> WGSL failed:\n${wgslRes.error}`);
      return { ok: false, wgsl: "", error: wgslRes.error };
    }
    this.lastWgsl = wgslRes.wgsl;

    const hasWebGpu = await this._initWebGpu();
    if (hasWebGpu) {
      try {
        await this._buildWebGpuPipeline(wgslRes.wgsl, { vertEntry, fragEntry, compEntry });
      } catch (err) {
        this.onError(`WebGPU pipeline error: ${err?.message || err}`);
        return { ok: false, wgsl: wgslRes.wgsl, error: String(err) };
      }
      this.paused = false;
      this.frame = 0;
      this.elapsedBeforePause = 0;
      this.startTime = performance.now();
      this.fpsLast = this.startTime;
      this.fpsFrames = 0;
      this._tickWebGpu();
      return { ok: true, wgsl: wgslRes.wgsl, backend: "WebGPU" };
    }

    // Fallback to WebGL2 for fragment shaders when WebGPU is unavailable
    if (fragEntry) {
      const glslRes = naga.spvToGlsl(spvBytes, "fragment", fragEntry.name);
      if (!glslRes.ok) {
        this.onError(`WebGPU unavailable and GLSL fallback failed:\n${glslRes.error}`);
        return { ok: false, wgsl: wgslRes.wgsl, error: glslRes.error };
      }
      try {
        this._buildWebGl2Pipeline(glslRes.glsl);
      } catch (err) {
        this.onError(`WebGL2 fallback error: ${err?.message || err}`);
        return { ok: false, wgsl: wgslRes.wgsl, error: String(err) };
      }
      this.backend = "WebGL2";
      this.paused = false;
      this.frame = 0;
      this.elapsedBeforePause = 0;
      this.startTime = performance.now();
      this.fpsLast = this.startTime;
      this.fpsFrames = 0;
      this._tickWebGl2();
      return { ok: true, wgsl: wgslRes.wgsl, backend: "WebGL2" };
    }

    const errMsg =
      "This shader uses a compute (or custom-vertex) stage, which requires WebGPU to execute in the browser.\n\n" +
      "How to enable WebGPU:\n" +
      "  • Chrome / Chromium (Linux): launch with\n" +
      "      google-chrome --enable-unsafe-webgpu --enable-features=Vulkan --ozone-platform=x11\n" +
      "    (Chromium flags, not inside --js-flags; `--ozone-platform=x11` is often required on Linux for Vulkan)\n" +
      "    or enable `chrome://flags/#enable-unsafe-webgpu`\n" +
      "  • Firefox: open `about:config` and set `dom.webgpu.enabled` = `true`\n" +
      "  • Safari: Settings → Feature Flags → WebGPU\n" +
      "  • Note: WebGPU also requires a secure context (`https://` or `http://localhost`).\n\n" +
      "Tip: Fragment shaders automatically fall back to WebGL2, and you can still inspect the compiled WGSL, SPIR-V, and MIR in the tabs above or download the `.spv` binary." +
      (this.webgpuUnavailableReason ? `\n\nDetails: ${this.webgpuUnavailableReason}` : "");
    this.onError(errMsg, { webgpuUnsupported: true });
    return { ok: false, webgpuUnsupported: true, wgsl: wgslRes.wgsl, error: errMsg };
  }

  async _buildWebGpuPipeline(wgslCode, { vertEntry, fragEntry, compEntry }) {
    this._syncCanvasSize();
    const module = this.device.createShaderModule({ code: wgslCode });
    const info = await module.getCompilationInfo();
    const errs = info.messages.filter((m) => m.type === "error");
    if (errs.length > 0) {
      throw new Error(errs.map((e) => `L${e.lineNum}: ${e.message}`).join("\n"));
    }

    this.computePipeline = null;
    this.blitPipeline = null;
    this.renderPipeline = null;

    if (compEntry) {
      this.mode = "compute";
      this.workgroupSize = compEntry.workgroupSize || [8, 8, 1];
      this.computePipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module, entryPoint: compEntry.name },
      });
      const blitMod = this.device.createShaderModule({ code: COMPUTE_BLIT_WGSL });
      this.blitPipeline = this.device.createRenderPipeline({
        layout: "auto",
        vertex: { module: blitMod, entryPoint: "vs_main" },
        fragment: { module: blitMod, entryPoint: "fs_main", targets: [{ format: this.format }] },
        primitive: { topology: "triangle-list" },
      });
      this._ensureComputeStorageBuffer(this.canvas.width, this.canvas.height);
      this._rebuildComputeBindGroups();
    } else if (fragEntry) {
      this.mode = "render";
      const vertMod = vertEntry ? module : this.device.createShaderModule({ code: FULLSCREEN_VERT_WGSL });
      this.renderPipeline = this.device.createRenderPipeline({
        layout: "auto",
        vertex: { module: vertMod, entryPoint: vertEntry ? vertEntry.name : "vs_main" },
        fragment: { module, entryPoint: fragEntry.name, targets: [{ format: this.format }] },
        primitive: { topology: "triangle-list" },
      });
      try {
        this.bindGroup = this.device.createBindGroup({
          layout: this.renderPipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
        });
      } catch {
        this.bindGroup = null;
      }
    } else {
      throw new Error("Shader module has no fragment or compute entry point to display.");
    }
  }

  _rebuildComputeBindGroups() {
    this.bindGroup = this.device.createBindGroup({
      layout: this.computePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.storageBuffer } },
      ],
    });
    this.blitBindGroup = this.device.createBindGroup({
      layout: this.blitPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.storageBuffer } },
      ],
    });
  }

  _writeUniforms(timeSec) {
    const data = new ArrayBuffer(32);
    const f32 = new Float32Array(data);
    const u32 = new Uint32Array(data);
    f32[0] = timeSec;
    u32[1] = this.frame >>> 0;
    f32[2] = this.canvas.width;
    f32[3] = this.canvas.height;
    f32[4] = this.mouse[0];
    f32[5] = this.mouse[1];
    f32[6] = this.mouse[2];
    f32[7] = this.mouse[3];
    return data;
  }

  _tickWebGpu = () => {
    if (this.paused || !this.device) return;
    const resized = this._syncCanvasSize();
    const now = performance.now();
    const timeSec = this.elapsedBeforePause + (now - this.startTime) / 1000;
    const uBytes = this._writeUniforms(timeSec);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uBytes);

    const enc = this.device.createCommandEncoder();
    if (this.mode === "compute" && this.computePipeline) {
      if (resized && this._ensureComputeStorageBuffer(this.canvas.width, this.canvas.height)) {
        this._rebuildComputeBindGroups();
      }
      const cpass = enc.beginComputePass();
      cpass.setPipeline(this.computePipeline);
      cpass.setBindGroup(0, this.bindGroup);
      const wgX = Math.ceil(this.canvas.width / this.workgroupSize[0]);
      const wgY = Math.ceil(this.canvas.height / this.workgroupSize[1]);
      cpass.dispatchWorkgroups(wgX, wgY, 1);
      cpass.end();

      const view = this.context.getCurrentTexture().createView();
      const rpass = enc.beginRenderPass({
        colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      rpass.setPipeline(this.blitPipeline);
      rpass.setBindGroup(0, this.blitBindGroup);
      rpass.draw(3);
      rpass.end();
    } else if (this.renderPipeline) {
      const view = this.context.getCurrentTexture().createView();
      const rpass = enc.beginRenderPass({
        colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      rpass.setPipeline(this.renderPipeline);
      if (this.bindGroup) rpass.setBindGroup(0, this.bindGroup);
      rpass.draw(3);
      rpass.end();
    }

    this.device.queue.submit([enc.finish()]);
    this._recordFrame(now, timeSec);
    this.rafId = requestAnimationFrame(this._tickWebGpu);
  };

  _buildWebGl2Pipeline(fragGlsl) {
    const gl = this.gl || this.canvas.getContext("webgl2");
    if (!gl) throw new Error("WebGL2 context unavailable");
    this.gl = gl;
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) || "GLSL compile error");
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, FULLSCREEN_VERT_GLSL);
    const fs = compile(gl.FRAGMENT_SHADER, fragGlsl);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || "GLSL link error");
    }
    this.glProgram = prog;
    this.glUbo = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.glUbo);
    gl.bufferData(gl.UNIFORM_BUFFER, 32, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.glUbo);
  }

  _tickWebGl2 = () => {
    if (this.paused || !this.gl || !this.glProgram) return;
    this._syncCanvasSize();
    const gl = this.gl;
    const now = performance.now();
    const timeSec = this.elapsedBeforePause + (now - this.startTime) / 1000;
    const uBytes = this._writeUniforms(timeSec);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.glProgram);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.glUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uBytes);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._recordFrame(now, timeSec);
    this.rafId = requestAnimationFrame(this._tickWebGl2);
  };

  _recordFrame(now, timeSec) {
    this.frame++;
    this.fpsFrames++;
    if (now - this.fpsLast >= 400) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLast));
      this.fpsFrames = 0;
      this.fpsLast = now;
      this.onStats({ fps, frame: this.frame, time: timeSec, backend: this.backend, width: this.canvas.width, height: this.canvas.height });
    }
  }

  togglePause() {
    if (this.paused) {
      this.paused = false;
      this.startTime = performance.now();
      if (this.backend === "WebGPU") this._tickWebGpu();
      else if (this.backend === "WebGL2") this._tickWebGl2();
    } else {
      this.elapsedBeforePause += (performance.now() - this.startTime) / 1000;
      this.paused = true;
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    return this.paused;
  }

  reset() {
    this.frame = 0;
    this.elapsedBeforePause = 0;
    this.startTime = performance.now();
  }

  stop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.paused = true;
  }
}
