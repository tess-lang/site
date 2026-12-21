# tess-lang.dev

Pure-Tess static website generator (using `/markdown`) and freestanding browser Playground (`tess.wasm` + `naga.wasm`) for the **Tess** programming language (`https://tess-lang.dev/`).

## Building Locally

Requires sibling checkouts of [`tess`](https://github.com/tess-lang/tess), [`base`](https://github.com/tess-lang/base), [`docs`](https://github.com/tess-lang/docs), and [`tessup`](https://github.com/tess-lang/tessup) (plus Rust `wasm32-unknown-unknown` for `naga-wasm`, and optional Node.js only for running the browser-JS Playground runtime smoke test `test/smoke.mjs`; zero `npm` or `node_modules` required):

```bash
# Build site + Playground (pure Tess, zero Node.js)
../tess/tess-out/bin/tess build --base-root ../base

# Build site + Playground + run pure-Tess HTML/link checks and JS Playground smoke tests
../tess/tess-out/bin/tess build test --base-root ../base

# Start local dev server with live rebuilds
../tess/tess-out/bin/tess build serve --base-root ../base
```

## Deployment

Pushes to `main` are built, tested, and deployed to Cloudflare Pages via [`.github/workflows/ci-deploy.yml`](.github/workflows/ci-deploy.yml).

## License

Licensed under the **zlib License** — see [LICENSE](LICENSE).
