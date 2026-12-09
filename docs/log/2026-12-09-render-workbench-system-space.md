# 2026-12-09: `render-workbench-system-space` (M6 SystemSpacePass Interactive Workbench)

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Issue:** `#1588` (`enhancement,size-S`, Wave-26 assignment from `#3872`)
- **Branch:** `antigravity/feat-1588-render-workbench-system-space` (from `origin/main@117ab4ba`)
- **Owns:** `packages/render/workbench/system-space.html`, `packages/render/workbench/system-space.ts`, `docs/log/2026-12-09-render-workbench-system-space.md`
- **Status:** Complete — standalone interactive M6 whole-ring `SystemSpacePass` WebGPU workbench built and verified on real Apple Metal 3 hardware with zero edits to `packages/render/src/**`, `packages/render/workbench/index.html`, `#1503`, `packages/core`, or `pnpm-lock.yaml`.

## Features Implemented

1. **`packages/render/workbench/system-space.html` + `packages/render/workbench/system-space.ts`:**
   - **Camera & Orbital Controls:** Interactive view presets (`whole-ring`, `great-wrecked` 1 AU, `rim-ascent` low rim departure, `corona-close`, `overhead` pole), spherical/cylindrical **Radius (`0.22–2.80 R`)**, **Altitude Z (`-1.30–+1.30 R`)**, and **Orbit Azimuth (`0–360°`)** sliders, plus pointer-drag look, wheel zoom, and `R` reset (`buildOrbitCameraBasis` preserves orthonormal right-handed star-centered basis across poles).
   - **Ring, Corona, & Breach Controls:** Open-set `@arcward/content` + `@arcward/ringspec` ring-class (`small`..`great`) & star-class (`M`..`A`) pickers, structural breach condition selector (`pristine 0%`, `weathered 8%`, `failing 35%`, `wrecked 72%`), **Corona × (`0.25–4.00×`)** (scaling solar luminosity + angular radius), **Shadow φ (`0–360°`)**, **Launch Arc (`0–1`)**, **Blend α (`0–1`)**, **Ocean % (`5–90%`)**.
   - **Pass Verification Controls:** `Active` fast-skip toggle, `Auto-orbit`, `Coalesce` (`SystemSpaceBackdropPass` toggles depthless `rgba16float` shared pass vs `depthStoreOp: 'discard'` standalone `loadOp: 'load'` fallback), `Reduced motion`, `Tier: low | high` quality switch, and `globalThis.__systemSpaceWorkbench` automation API (`setScene`, `stepFrames`, `resetHistograms`, `stats`).

## Verification & Apple Metal 3 Measurements

- **Typecheck / Lint / Repo invariants:**
  - `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
  - `pnpm --filter @arcward/render lint`: PASS (`Checked 436 files`, `0` errors, `0` warnings)
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
  - `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`119/119` files, `755/755` tests)
  - `pnpm turbo run typecheck lint --affected`: PASS (`4/4`)
  - `pnpm --filter @arcward/web build`: PASS (`817 ms`)
- **Live Vite + Headless Chromium Apple Metal 3 (`channel: 'chromium'`, adapter `apple · metal-3`, `0` uncaptured WebGPU / console / page errors):**
  - Interactive UI verification: preset/slider changes (`great-wrecked`, `coronaScale = 2.50`, `altR = 0.80`) update GPU state, `#chk-active` unchecked produces `lastActive = false, lastDrawCalls = 0`.
  - **`laptop-coalesced` (`1920x1080`, `low`, `lastCoalesced: true`):** shared pass `gpu.workbench-backdrop p50 = 0.201 ms / p95 = 1.079 ms`, `render.frame CPU p50 = 0.039 ms / p95 = 0.193 ms`
  - **`laptop-standalone` (`1920x1080`, `low`, `lastCoalesced: false`):** isolated `gpu.system-space p50 = 0.166 ms / p95 = 0.327 ms`, `render.frame CPU p50 = 0.037 ms / p95 = 0.191 ms`
  - **`hero-coalesced` (`2560x1440`, `high`, `lastCoalesced: true`):** shared pass `p50 = 0.308 ms / p95 = 3.642 ms`, `render.frame CPU p50 = 0.040 ms / p95 = 0.196 ms`
  - **`hero-standalone` (`2560x1440`, `high`, `lastCoalesced: false`):** isolated `gpu.system-space p50 = 0.312 ms / p95 = 0.452 ms`, `render.frame CPU p50 = 0.097 ms / p95 = 0.198 ms`
