# Arcward Capabilities, WebGPU Passes & Standalone Labs Launcher

## Question Answered

How can a player or contributor launch, filter, and compose safe `?flags=...&class=...` deep links across Arcward's flight mechanics, WebGPU atmospheric passes, exploration tools, and standalone Rule-6 labs from one lightweight hub without editing shared runtime registries?

## What It Shows

This standalone Rule-6 launcher hub provides:

- **Category Filters & Clickable Cards:** Browse *Flight & Boost*, *WebGPU Sky & Atmosphere*, *Ringworld Exploration Tools*, and *Standalone Physics & WASM Labs*, and load any capability or demo path directly into the deep-link compositor.
- **Curated Multi-Flag Bundles:** Switch cleanly between *Kzinti Flycycle Flight Pack* (`small`), *Terminator Storm & Sky Pack* (`great`), *Field Explorer & Caves Pack* (`bishop`), and the *24-flag M2-M6 Showcase Bundle* (`great`).
- **Strict URL Origin Sanitizer:** `sanitizeShowcaseOrigin(raw)` accepts only `http:` and `https:` origins and rejects `javascript:`, `data:`, `vbscript:`, and malformed inputs back to `https://arcward.app`.
- **Verified Repository Totals (`origin/main` count):** `77` `.wat/.wasm` kernels, `59` non-test `apps/web/src/flags/*.ts` modules, `47` `packages/render/src/*/pass.ts` modules, and `15` standalone demos/labs (`5` previously on `main` + `10` new demo branches including this hub).

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/overnight-showcase-hub/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/overnight-showcase-hub/index.html`, or run `pnpm exec vite` from repo root).
