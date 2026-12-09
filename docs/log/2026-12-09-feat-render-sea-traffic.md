# 2026-12-09 — Coastal Sailing Craft & Kelvin Foam Wakes (`?flags=sea-traffic`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-sea-traffic`
- **Scope:** 100% file-disjoint opt-in WebGPU render pass strictly inside `packages/render/src/sea-traffic/**` + this log file (zero edits to `packages/core`, `sky-flocks/`, `habitat-lights/`, `hero-landmarks/`, `models/`, `groundcover/`, `fauna/`, `water/`, or `pnpm-lock.yaml`).

## What Was Built

1. **Deterministic Open-Water Placement (`packages/render/src/sea-traffic/placement.ts`):**
   - Auto-discovered strictly behind `export const flag = 'sea-traffic'` at `SEA_TRAFFIC_PASS_ORDER = PASS_ORDER.water + 6` (`286`, after `water` `280`, before `shore-glow` `290`, `habitat-lights` `292` & `atmosphere` `300`).
   - Pure `0`-draw fast-skip gate (`seaTrafficSkipReason`): skips immediately with `0` draws on dry worlds (`oceanFraction <= 0.02`), airless worlds (`density <= 0.02`), and wrecked worlds (`condition === 'wrecked'`).
   - Wrap-safe ring-seeded `768 m` sea-lane grid (`floorMod` + `deltaAlong`, zero per-frame allocations via `createSeaTrafficPackScratch`, up to `128` vessels out to `4.0 km`), verifying open-water clearance (`groundH < -1.2 m` at center and vessel + 4 cardinal basin checks `< -0.5 m`), strictly excluding O'Neill Option B window strips via `isOneillWindowStrip` from `../sky/oneill.ts`.
   - Smooth cruising motion along elliptical bay loops (`4.8..9.2 m/s`) frozen cleanly to `cruiseTimeS = 0` under `reducedMotion`.

2. **Sculpted Coastal Sailboat, Kelvin Foam Wake & Single-Draw Pass (`packages/render/src/sea-traffic/mesh.ts`, `sea-traffic.wgsl`, `pass.ts`):**
   - Compact outward-CW procedural vessel mesh (`< 32 KiB` total static + instance VRAM): double-ended coastal hull + teak deck/cabin, double-sided billowed triangular mainsail & foresail jib, warm mast-head dusk/night navigation lantern, and `28 m` trailing **V-shaped Kelvin foam wake** (`19.5°` half-angle chevron arms at `z = 0.18 m`).
   - **1 single instanced draw call** (`pass.drawIndexed(indexCount, visible, 0, 0, 0)`), `shader-f16` + `f32` fallback, coalesced into `ctx.sharedColorPass` when writable depth (`reversed-Z depthCompare: 'greater'`, `depthWriteEnabled: true`), **ZERO scale shrinking** across `4.0 km` (smooth IGN screen-door dither fade in `3.2..4.0 km` + animated Kelvin foam ripple breakup), warm backlit canvas sails, `sunVis`-gated dusk mast-head lantern, zero `pow()`, exact `0`-px `reducedMotion` freeze.

## Verification & Measurements

- **`node tools/check/src/cli.ts`:** PASS (`15/15` incl. `layers`, `imports`, `determinism`, `wgsl`, `perf-now`, `exports`, `ui-hygiene`, `content-manifest`).
- **`biome check packages/render/src/sea-traffic/`:** PASS (`5` files, `0` issues).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** PASS (`0` errors).
- **`@arcward/render` Node Vitest `src/sea-traffic/pass.test.ts`:** **1/1 file, 5/5 tests PASS** (`CPU pack = 0.0584 ms` vs `< 0.25 ms`; verified dry/airless/wrecked `0`-draw skips, outward CW normals, zero dry-land spawning, `s = 0` wrap invariance, and `0` O'Neill Option B window-strip violations).
- **`@arcward/render` real Apple Metal 3 Chromium WebGPU `src/sea-traffic/pass.browser.test.ts`:** **1/1 file, 3/3 tests PASS (`187 ms`)**, **`0` GPU validation errors**:
  - Compiles both `f32` and `shader-f16` (`f16=true`) cleanly.
  - **`gpu.sea-traffic` (`1080p high`, `drawn=16`, `calls=1`, `n=16`):** **`p50 = 0.0350 ms`**, `p95 = 0.3370 ms` (**2.9× under `< 0.10 ms` Metal 3 budget**!).
  - Verified dry-world `0`-draw skip, open-ocean `1`-draw coalesced rendering, live cruising & wake animation vs exact `0`-px `reducedMotion` freeze across `+3.14 s`, reversed-Z foreground depth occlusion (`0` leaked pixels), and O'Neill Option B (`bands === 6`) rendering.
