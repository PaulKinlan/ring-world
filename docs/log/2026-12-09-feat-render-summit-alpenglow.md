# 2026-12-09 — High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (`?flags=summit-alpenglow`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-summit-alpenglow`
- **Pass order:** `PASS_ORDER.clouds + 74` (`384`, strictly after `meadow-butterflies` `383` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `twilight-arch/`, `lenticular-caps/`, `alpine-spindrift/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/summit-alpenglow/placement.ts`
  - `packages/render/src/summit-alpenglow/summit-alpenglow.wgsl`
  - `packages/render/src/summit-alpenglow/pass.ts`
  - `packages/render/src/summit-alpenglow/pass.test.ts`
  - `packages/render/src/summit-alpenglow/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-summit-alpenglow.md`

## What Was Built

1. **Wrap-Safe High-Summit Alpenglow Finder & Twilight Window (`placement.ts`):**
   - Auto-discovered behind `?flags=summit-alpenglow` at unused `SUMMIT_ALPENGLOW_PASS_ORDER = PASS_ORDER.clouds + 74` (`384`).
   - Activates strictly during golden/blue-hour twilight (`sunElevRad ∈ [-0.09, +0.18]`, peaking across `[-0.02, +0.06]`) on atmospheric worlds (`density > 0.02`), wrapping high mountain summits & prominent ridges (`h >= 340 m`) in a soft rose-coral & warm-crimson atmospheric scattering halo above cool twilight valleys.
   - Concentric outward shell `120 m` grid (`±12` cells = `±1,440 m` range, up to `48` summits `high` / `24` `low`) with 5-point cross peak-snap, warm-frame `0`-probe cache, zero per-frame heap allocations, and injectable `SummitHeightSampler`.
   - Strict O'Neill Option B glass window-strip exclusion (`isSummitAlpenglowInOneillWindow`) supporting both even (`bands: 6`) and odd (`bands: 3`) strip counts, verifying center and `±halfWidthM` lateral halo edges + `1.5%` angular safety margin before probing terrain.
   - Strict `0`-draw / `0`-`writeBuffer` skips on `inactive`, `midday` (`> 0.18`), `deep-night` (`< -0.09`), `vacuum` (`<= 0.02`), `wrecked`, `no-summits`, and `zero-viewport`.

2. **Single-Draw Rose-Coral Alpenglow Shader & Coalesced Pass (`summit-alpenglow.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), automatic `shader-f16` (`saf16`/`savec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing horizontal billboard basis, sun-side flank warmth shift, smooth rose-coral to twilight crimson veil modulation (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), WCAG-calm additive HDR cap (`<= 0.28`), and exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`).
   - Coalesces cleanly into depth-attached or `hasReadOnlyDepth` `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, stale `#initToken` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/summit-alpenglow/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/summit-alpenglow/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `9/9` tests)**
  - Warm CPU `packSummitAlpenglowInto`: **`0.0159 ms/frame`** (`cacheHit=true`, `probes=0`, vs `0.15 ms` target budget)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/summit-alpenglow/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests, `219 ms`, `0` GPU validation errors)**
  - Verified rose-coral twilight halos (`R > 1.25*G`, `R > 1.2*B`), `lastCoalesced === true`, `0`-probe warm cache hit, exact `0`-px `reducedMotion` freeze (`+30 s`), `0`-draw/`0`-px skips (`midday`, `deep-night`, `vacuum`, `wrecked`), reversed-Z foreground occlusion (`0` leak), O'Neill Option B Land Strip active, and **`1080p high` warm frame encode: `normalised = 0.115 ms` (`f16=true`, `summits=48`, `cacheHit=true`, `probes=0`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
