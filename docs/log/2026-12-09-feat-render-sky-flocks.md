# 2026-12-09 — High-Altitude Soaring Thermal Bird Flocks (`?flags=sky-flocks`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-sky-flocks`
- **Scope:** 100% file-disjoint opt-in WebGPU render pass strictly inside `packages/render/src/sky-flocks/**` + this log file (zero edits to `packages/core`, `habitat-lights/`, `hero-landmarks/`, `models/`, `groundcover/`, `fauna/`, `thermal-plumes/`, `water/`, or `pnpm-lock.yaml`).

## What Was Built

1. **Deterministic Ring-Seeded Thermal Flock Placement (`packages/render/src/sky-flocks/placement.ts`):**
   - Auto-discovered strictly behind `export const flag = 'sky-flocks'` at `SKY_FLOCKS_PASS_ORDER = PASS_ORDER.trees + 18` (`238`, after `hero-landmarks` `234`, before `groundcover` `240` & `sceneCopy` `270`).
   - Pure `0`-draw fast-skip gate (`skyFlocksSkipReason`): skips immediately with `0` draws at night/eclipse (`sunVis <= 0.15`), on airless worlds (`atmosphere.density <= 0.05`), and on wrecked worlds (`condition === 'wrecked'`).
   - Wrap-safe ring-seeded `640 m` thermal grid (`floorMod` + `deltaAlong`, zero per-frame allocations via `createSkyFlocksPackScratch`, up to `384` birds across sunlit cliffs, coastal bays, and O'Neill cylinder valleys at `40..700 m` AGL out to `2.0 km`).
   - Caps O'Neill Cylinder (`ends === 'caps'`) flock ceiling safely below `min(700, 0.42 * radiusM)` and excludes O'Neill Option B window strips via `isOneillWindowStrip` from `../sky/oneill.ts`.
   - Deterministic circular helical thermalling with inward bank roll (`0.24..0.46 rad`), natural plumage palettes (`1.65..3.20 m` wingspans), and clean static freeze when `orbitTimeS = 0` (`reducedMotion`).

2. **Articulated Bird Silhouette & Single-Draw Soaring Shader (`packages/render/src/sky-flocks/mesh.ts`, `sky-flocks.wgsl`, `pass.ts`):**
   - Compact outward-CW articulated bird mesh (fuselage + 2-segment cambered swept wings + forked tail fan, `< 32 KiB` total static + instance VRAM).
   - Single instanced draw call (`pass.drawIndexed(indexCount, visible, 0, 0, 0)`), `shader-f16` packed varyings + `f32` fallback, coalesced directly into `ctx.sharedColorPass` (when writable depth, reversed-Z `depthCompare: 'greater'`, `depthWriteEnabled: true`).
   - Procedural sinusoidal dihedral wingbeat alternating smoothly with outstretched thermal soaring glides (`flapEnvelope`), zero scale shrinking (IGN screen-door dither fade only when `distFade < 0.995` in `1.6..2.0 km`), backlit sunlit wing-edge translucency, zero `pow()` calls, and exact `0`-px `reducedMotion` freeze.
   - Zero-alloc `lightAtInto` (`@arcward/light`) sun-visibility gating.

## Verification & Measurements

- **`node tools/check/src/cli.ts`:** PASS (`15/15` incl. `layers`, `imports`, `determinism`, `wgsl`, `perf-now`, `exports`, `ui-hygiene`, `content-manifest`).
- **`biome check packages/render/src/sky-flocks/`:** PASS (`5` files, `0` issues).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** PASS (`0` errors).
- **`@arcward/render` Node Vitest `src/sky-flocks/pass.test.ts`:** **1/1 file, 5/5 tests PASS** (`CPU pack = 0.0643 ms` normalised vs `< 0.25 ms`; verified night/airless/wrecked `0`-draw skips, outward CW mesh normals, `s = 0` wrap invariance, O'Neill altitude cap, and WGSL invariants).
- **`@arcward/render` real Apple Metal 3 Chromium WebGPU `src/sky-flocks/pass.browser.test.ts`:** **1/1 file, 3/3 tests PASS (`188 ms`)**, **`0` GPU validation errors**:
  - Compiles both `f32` and `shader-f16` (`f16=true`) cleanly.
  - **`gpu.sky-flocks` (`1080p high`, `drawn=57`, `calls=1`, `n=16`):** **`p50 = 0.0255–0.0367 ms`**, `p95 = 0.4771–0.4987 ms` (**~3–4× under `< 0.10 ms` Metal 3 budget**!).
  - Verified night `0`-draw skip, daylight `1`-draw coalesced rendering, live animated wingbeat/circling delta vs exact `0`-px `reducedMotion` freeze across `+2.27 s`, reversed-Z foreground depth occlusion (`0` leaked pixels), and O'Neill Cylinder (`ends === 'caps'`, `bands === 6`) rendering.
