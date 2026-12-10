import { highlightTess } from "./highlight.js";

function encodeBase64UrlUtf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function attachCodeActions() {
  const pgBase = document.body.dataset.playgroundBase || "./playground/";

  for (const pre of document.querySelectorAll("pre.doc-code")) {
    const codeEl = pre.querySelector("code");
    if (!codeEl) continue;
    const lang = codeEl.dataset.lang || "";
    const title = codeEl.dataset.title || lang;
    const noplay = codeEl.dataset.noplay === "true";
    const raw = codeEl.textContent.trimEnd();

    if (lang === "tess") {
      codeEl.innerHTML = highlightTess(raw);
    }

    // Add Open in Playground + Copy controls to named, runnable pre.doc-code blocks inside .doc-content.
    // Plain unlabeled fences (`!lang`) and `noplay`/`snippet` fragments stay compact and chrome-free.
    if (pre.closest(".doc-content")) {
      if (!lang || noplay) {
        pre.classList.add("doc-code-plain");
        continue;
      }

      const shell = document.createElement("div");
      shell.className = "code-block-shell";
      const bar = document.createElement("div");
      bar.className = "code-block-bar";

      const label = document.createElement("span");
      label.textContent = title;
      bar.appendChild(label);

      const actions = document.createElement("div");
      actions.className = "code-card-actions";

      if (lang === "tess") {
        const openLink = document.createElement("a");
        openLink.className = "code-action-btn primary";
        openLink.href = `${pgBase}?code=${encodeBase64UrlUtf8(raw)}`;
        openLink.textContent = "Open in Playground ↗";
        actions.appendChild(openLink);
      }

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "code-action-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(raw);
          copyBtn.textContent = "Copied";
          setTimeout(() => { copyBtn.textContent = "Copy"; }, 1400);
        } catch (_) {
          copyBtn.textContent = "Failed";
        }
      });
      actions.appendChild(copyBtn);

      bar.appendChild(actions);
      const previewEl = pre.nextElementSibling?.classList.contains("code-block-preview")
        ? pre.nextElementSibling
        : null;
      pre.parentNode.insertBefore(shell, pre);
      shell.appendChild(bar);
      shell.appendChild(pre);
      if (previewEl) {
        shell.appendChild(previewEl);
      }
    }
  }
}

const PREVIEW_VERT_GLSL = `#version 300 es
precision highp float;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
}
`;

function initShaderPreviews() {
  const boxes = [...document.querySelectorAll(".code-block-shader")];
  if (boxes.length === 0) return;

  const reducedMotionMq = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  for (const box of boxes) {
    const canvas = box.querySelector(".code-shader-canvas");
    const glslEl = box.querySelector(".code-shader-glsl");
    const toggleBtn = box.querySelector(".shader-toggle-btn");
    const fallbackEl = box.querySelector(".code-shader-fallback");
    if (!canvas || !glslEl) continue;

    const showFallback = () => {
      box.classList.add("is-paused");
      canvas.hidden = true;
      if (toggleBtn) toggleBtn.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
    };

    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });
    if (!gl) {
      showFallback();
      continue;
    }

    const compileShader = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compileShader(gl.VERTEX_SHADER, PREVIEW_VERT_GLSL);
    const fs = compileShader(gl.FRAGMENT_SHADER, glslEl.textContent.trim());
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      showFallback();
      continue;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      showFallback();
      continue;
    }

    if (gl.getProgramParameter(prog, gl.ACTIVE_UNIFORM_BLOCKS) > 0) {
      gl.uniformBlockBinding(prog, 0, 0);
    }

    const ubo = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, 32, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);

    const uniformBuf = new ArrayBuffer(32);
    const uniformF32 = new Float32Array(uniformBuf);
    const uniformU32 = new Uint32Array(uniformBuf);

    let userPaused = Boolean(reducedMotionMq?.matches);
    let inView = false;
    let pageVisible = !document.hidden;
    let contextLost = false;
    let rafId = null;
    let lastNow = 0;
    let elapsed = 0.8;
    let frame = 0;

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(64, Math.floor((rect.width || 640) * dpr));
      const h = Math.max(64, Math.floor((rect.height || 156) * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const drawFrame = () => {
      if (contextLost) return;
      syncSize();
      uniformF32[0] = elapsed;
      uniformU32[1] = frame >>> 0;
      uniformF32[2] = canvas.width;
      uniformF32[3] = canvas.height;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uniformBuf);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frame++;
    };

    const updateUi = () => {
      const active = !userPaused && inView && pageVisible && !contextLost;
      box.classList.toggle("is-paused", !active);
      if (toggleBtn) {
        toggleBtn.textContent = userPaused ? "Play" : "Pause";
        toggleBtn.setAttribute("aria-pressed", String(userPaused));
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now) => {
      if (userPaused || !inView || !pageVisible || contextLost) {
        rafId = null;
        return;
      }
      if (lastNow > 0) {
        elapsed += Math.min(0.1, (now - lastNow) / 1000);
      }
      lastNow = now;
      drawFrame();
      rafId = requestAnimationFrame(tick);
    };

    const syncRunState = () => {
      const shouldRun = !userPaused && inView && pageVisible && !contextLost;
      updateUi();
      if (shouldRun && rafId === null) {
        lastNow = performance.now();
        rafId = requestAnimationFrame(tick);
      } else if (!shouldRun) {
        stopLoop();
      }
    };

    // Always render one crisp frame immediately (covers reduced-motion and paused state).
    drawFrame();
    updateUi();

    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        userPaused = !userPaused;
        syncRunState();
      });
    }

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (entries) => {
          inView = entries.some((e) => e.isIntersecting);
          if (inView && userPaused) drawFrame();
          syncRunState();
        },
        { threshold: 0.01 }
      );
      io.observe(canvas);
    } else {
      inView = true;
      syncRunState();
    }

    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(() => {
        if (rafId === null) drawFrame();
      });
      ro.observe(canvas);
    }

    document.addEventListener("visibilitychange", () => {
      pageVisible = !document.hidden;
      syncRunState();
    });

    if (reducedMotionMq?.addEventListener) {
      reducedMotionMq.addEventListener("change", (e) => {
        if (e.matches) {
          userPaused = true;
          syncRunState();
        }
      });
    }

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      contextLost = true;
      stopLoop();
      updateUi();
    });
  }
}

function initDocsSidebar() {
  const toggle = document.getElementById("toc-toggle");
  const sidebar = document.getElementById("docs-sidebar");
  const scrollSidebarTo = (el) => {
    if (!sidebar || !el || sidebar.clientHeight === 0) return;
    const elRect = el.getBoundingClientRect();
    const sbRect = sidebar.getBoundingClientRect();
    const pad = 12;
    if (elRect.top < sbRect.top + pad) {
      sidebar.scrollTop -= sbRect.top + pad - elRect.top;
    } else if (elRect.bottom > sbRect.bottom - pad) {
      sidebar.scrollTop += elRect.bottom - (sbRect.bottom - pad);
    }
  };
  const setSidebarOpen = (open) => {
    if (!toggle || !sidebar) return;
    sidebar.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Hide Contents" : "Contents";
    if (open) {
      const active = sidebar.querySelector(".toc-list a.active");
      if (active) scrollSidebarTo(active);
    }
  };
  if (toggle && sidebar) {
    toggle.addEventListener("click", () => {
      setSidebarOpen(!sidebar.classList.contains("open"));
    });
    sidebar.addEventListener("click", (e) => {
      if (e.target.closest('a[href^="#"]')) {
        setSidebarOpen(false);
      }
    });
    document.addEventListener("click", (e) => {
      if (
        sidebar.classList.contains("open") &&
        !sidebar.contains(e.target) &&
        !toggle.contains(e.target)
      ) {
        setSidebarOpen(false);
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && sidebar.classList.contains("open")) {
        setSidebarOpen(false);
      }
    });
  }

  const tocLinks = [...document.querySelectorAll('.toc-list a[href^="#"]')];
  if (tocLinks.length === 0) return;

  const linkById = new Map();
  for (const link of tocLinks) {
    linkById.set(link.getAttribute("href").slice(1), link);
  }

  const headings = [...document.querySelectorAll(".doc-content h2[id], .doc-content h3[id]")]
    .filter((h) => linkById.has(h.id));
  if (headings.length === 0) return;

  let currentId = null;
  const setActive = (id, { scrollSidebar = true } = {}) => {
    if (id === currentId) return;
    currentId = id;
    for (const l of tocLinks) l.classList.remove("active");
    const active = linkById.get(id);
    if (active) {
      active.classList.add("active");
      if (scrollSidebar) {
        scrollSidebarTo(active);
      }
    }
  };

  const scroller = document.querySelector(".page-scroll");
  const scrollTarget = scroller || window;

  let pendingClickId = null;
  let pendingTimer = null;
  const clearPendingClick = () => {
    pendingClickId = null;
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };
  const armPendingTimer = () => {
    if (pendingTimer !== null) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(clearPendingClick, 200);
  };

  if (sidebar) {
    sidebar.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const link = e.target.closest('.toc-list a[href^="#"]');
      if (!link) return;
      const id = link.getAttribute("href").slice(1);
      if (!linkById.has(id)) return;
      pendingClickId = id;
      armPendingTimer();
      setActive(id, { scrollSidebar: false });
    });
  }

  const updateActive = () => {
    if (pendingClickId !== null) return;

    const topEdge = scroller
      ? scroller.getBoundingClientRect().top
      : (document.querySelector(".site-header")?.getBoundingClientRect().height || 48);
    const threshold = topEdge + 32;

    const atBottom = scroller
      ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
      : window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    if (atBottom) {
      setActive(headings[headings.length - 1].id);
      return;
    }

    let activeId = headings[0].id;
    for (const h of headings) {
      if (h.getBoundingClientRect().top <= threshold) {
        activeId = h.id;
      } else {
        break;
      }
    }
    setActive(activeId);
  };

  let rafPending = false;
  const scheduleUpdate = () => {
    if (pendingClickId !== null) {
      armPendingTimer();
      return;
    }
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateActive();
    });
  };

  const cancelPendingOnUserScroll = () => {
    if (pendingClickId !== null) {
      clearPendingClick();
      scheduleUpdate();
    }
  };

  scrollTarget.addEventListener("scroll", scheduleUpdate, { passive: true });
  scrollTarget.addEventListener("scrollend", clearPendingClick, { passive: true });
  scrollTarget.addEventListener("wheel", cancelPendingOnUserScroll, { passive: true });
  scrollTarget.addEventListener("touchstart", cancelPendingOnUserScroll, { passive: true });
  scrollTarget.addEventListener("pointerdown", (e) => {
    if (sidebar && sidebar.contains(e.target)) return;
    cancelPendingOnUserScroll();
  }, { passive: true });
  window.addEventListener("resize", scheduleUpdate, { passive: true });
  window.addEventListener("hashchange", scheduleUpdate);
  updateActive();
}

attachCodeActions();
initShaderPreviews();
initDocsSidebar();
