# tess-lang.dev

Static website generator and freestanding browser Playground (`tess.wasm` + `naga.wasm`) for the **Tess** programming language (`https://tess-lang.dev/`).

## Building Locally

Requires sibling checkouts of [`tess`](https://github.com/tess-lang/tess), [`base`](https://github.com/tess-lang/base), [`docs`](https://github.com/tess-lang/docs), and [`tessup`](https://github.com/tess-lang/tessup) (plus Rust `wasm32-unknown-unknown` for `naga-wasm` and Node.js for tests):

```bash
# Build site + Playground + run markdown & Playwright/Node smoke tests
../tess/tess-out/bin/tess build test --base-root ../base

# Start local dev server with live rebuilds
../tess/tess-out/bin/tess build serve --base-root ../base
```

## Deployment

Pushes to `main` are built, tested, and deployed to Cloudflare Pages via [`.github/workflows/ci-deploy.yml`](.github/workflows/ci-deploy.yml).

## License

Licensed under the **zlib License** — see [LICENSE](LICENSE).
