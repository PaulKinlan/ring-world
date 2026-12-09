# 2026-12-09 — Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination (`?flags=cloud-lightning`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-cloud-lightning`
- **Pass order:** `PASS_ORDER.clouds + 53` (`363`, strictly after `zodiacal-band` `362` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `clouds/`, `cloud-virga/`, `weather/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/cloud-lightning/placement.ts`
  - `packages/render/src/cloud-lightning/cloud-lightning.wgsl`
  - `packages/render/src/cloud-lightning/pass.ts`
  - `packages/render/src/cloud-lightning/pass.test.ts`
  - `packages/render/src/cloud-lightning/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-cloud-lightning.md`

## What Was Built

1. **Deterministic Wrap-Safe Mesoscale Thunderhead Placement (`placement.ts`):**
   - Auto-discovered behind `?flags=cloud-lightning` at unused `CLOUD_LIGHTNING_PASS_ORDER = PASS_ORDER.clouds + 53` (`363`).
   - Concentric outward shell search (`±5` cells, `2,800 m` spacing on open rings -> `1.4..14 km` distant horizon band; dynamically scaled inside closed O'Neill cylinders) keeping up to `32` thunderhead anvil cells (`16` on `low` quality) with a warm-frame `0`-scan cache and zero per-frame heap allocations.
   - **WCAG 2.3.1 safety invariants:**
     - Strictly slow, soft breathing/swelling modulation (`freqHz ∈ [0.10, 0.28] Hz`, hard-capped at `CLOUD_LIGHTNING_MAX_FREQ_HZ = 0.35 Hz` — >8× below WCAG 3 Hz flash threshold, zero strobe impulses).
     - WCAG-calm additive HDR cap (`CLOUD_LIGHTNING_HDR_CAP = 0.34`).
     - Exact `0`-byte buffer freeze & `0`-px framebuffer delta under `reducedMotion = true` (`CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S = 18.0 s`, holding a serene static storm-cloud glow).
   - **Habitat geometry & storm-deck physics:**
     - Closed O'Neill cylinders strictly cap thunderhead anvil top altitude `<= 0.55 * R` (`CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC = 0.55`).
     - Strict O'Neill Option B glass window-strip exclusion (`isCloudLightningInOneillWindow`) supporting both even (`bands: 6`) and odd (`bands: 3`) strip counts, checking center and `±halfWidthM` lateral anvil edges + `1.5%` angular safety margin.
     - Strict `0`-draw / `0`-`writeBuffer` skips on `vacuum` (`density <= 0.02`), `wrecked`, `inactive`, `zero-viewport`, and `clear-arid` desert midday / zero-storm frames.

2. **Single-Draw Intra-Cloud Sheet Glow & Anvil Shader (`cloud-lightning.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, cellCount)`), automatic `shader-f16` (`clf16`/`clvec4`) + `f32` fallback, exact left-handed Arcward camera-facing horizontal billboard basis routed through `cylinderCamRelPos`, anvil flare geometry, smooth raised-cosine multi-lobe violet-blue core + warm-amber atmospheric anvil illumination, zero `pow()` calls, zero fragment derivatives, and strict `smoothstep(lo < hi)`.
   - Coalesces cleanly into depth-attached or read-only-depth `ctx.sharedColorPass` using HiFi-TAA dynamic-resolution-safe `applySharedColorViewport`, with additive blending (`one`, `one`), `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, stale async `init` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/cloud-lightning/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/cloud-lightning/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `9/9` tests)**
  - Warm CPU `packCloudLightningInto`: **`0.0172 ms/frame`** (`cacheHit=true`, `cellsScanned=0`, vs `0.15 ms` target budget)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cloud-lightning/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests, `127 ms`, `0` GPU validation errors)**
  - Verified live violet-amber intra-cloud glows, `lastCoalesced === true`, slow breathing swell vs exact `0`-px `reducedMotion` freeze (`+28 s`), `0`-draw/`0`-px skips (`inactive`, `clear-arid`, `vacuum`, `wrecked`), reversed-Z foreground occlusion (`0` leak), closed O'Neill Option B cylinder ceiling (`<= 0.55 * R`) & Land Strip activity, and **`1080p high` warm frame encode: `normalised = 0.105 ms` (`f16=true`, `cells=32`, `cacheHit=true`, `scanned=0`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
