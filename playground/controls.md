## Playground Help

- **Documentation:** See the [Walkthrough](../walkthrough/), [Quick Reference](../docs/), and full [Specification](../docs/spec/) in the top navigation bar.
- **Entry & Globals:** Exported `public` functions appear in the *Entry* bar below the editor (defaulting to `main`), alongside inputs for scalar arguments and `public shared` mutable globals.
- **Shortcuts & Editor:**
  - <kbd>Ctrl</kbd>+<kbd>Enter</kbd> compiles and runs
  - <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> typechecks and verifies MIR
  - <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> indents or outdents (spaces only; tabs expand to 4 spaces)
  - Toggle **Live check** for inline diagnostics, and click the gutter or **Jump** bar to navigate to errors
  - Hover over any symbol, expression, or stdlib path to inspect its inferred type, effects, and doc comment
- **Inspection & Optimization:** Switch between side-by-side and stacked layouts, drag the splitter to resize, choose an optimization preset (`Debug`, `Basic`, `Release Safe`, `Release Fast`), or toggle **Compare** to diff two presets side by side across **WAT**, **WGSL**, **SPIR-V**, **MIR**, and **Binary**.
- **Browser Runtime Notes:**
  - The compiler runs locally in WebAssembly (`tess.wasm`) with zero network calls after load.
  - One-shot `/ctrl/Cont` generators use WebAssembly stack-switching (WasmFX), which currently requires a browser flag such as Chrome's `--js-flags="--wasm-wasmfx"` (supported out of the box in native `tess run`).
  - Shader examples compile to SPIR-V 1.6, translate to WGSL/GLSL via Naga, and render live on WebGPU (with a WebGL2 fallback).
  - Assertion failures from `/testing/*` appear in the **Output** tab.
