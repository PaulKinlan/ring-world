# Session Log — 2026-12-09 — High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps (`?flags=cirrus-wisps`)

**Agent:** `terrain-fix` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-render-cirrus-wisps`
**Flag:** `?flags=cirrus-wisps` (off by default; zero impact on default path)
**Pass order:** `CIRRUS_WISPS_PASS_ORDER = PASS_ORDER.clouds + 80` (`390`, unused)

## What Was Built

Added an opt-in, auto-discovered fullscreen HDR sky pass (`packages/render/src/cirrus-wisps/**`) that renders sweeping high-altitude (`8–12 km`) feathery **cirrus mare's-tail filaments** drifting across the upper sky dome on both **open Ringworlds** and **O'Neill Option B glass window strips**, catching silver-white midday sun and luminous gold-apricot-rose twilight afterglow long after low cumulus clouds fall into shadow.

### Files Created
1. `packages/render/src/cirrus-wisps/types.ts` — Flag (`cirrus-wisps`), pass order (`390 = PASS_ORDER.clouds + 80`), uniform layout (`36` floats / `144 B`), `CIRRUS_WISPS_VACUUM_DENSITY = 0.02`, `CIRRUS_WISPS_MIN_SUN_ELEV_RAD = -0.14`, and `CIRRUS_WISPS_MAX_HDR = 0.28`.
2. `packages/render/src/cirrus-wisps/model.ts` — Pure CPU fast-skip classifier (`option-a`, `wrecked`, `vacuum <= 0.02`, `deep-night`, `zero-viewport`, `invalid-view`, `disabled`), dual-habitat dispatch (`open-ring` + `oneill-option-b` normalizing even `6` & odd `3` bands via `windowBandPairCount`), `cirrusWispsWindowMask(sNorm, bandPairs)`, smooth twilight gold-apricot-rose factor, exact left-handed Arcward camera basis, and exact `0`-byte `reducedMotion` freeze (`animPhase = 0`).
3. `packages/render/src/cirrus-wisps/cirrus-wisps.wgsl` — Fast elevation (`ray.z <= 0.02` on open rings) & analytic `O(1)` Option B cylinder-barrel window mask early-outs (emitting exact `0` on end-caps and land strips) BEFORE `textureLoad(depthTex)`; strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0`) for exact `0` bleed onto foreground mountains/trees; 10 km dome projection with upper-troposphere jet-stream frame, curved mare's-tail fallstreak hook warp, anisotropic combed fibrous streaks, forward-sun silver-lining halo sheen, silver-white midday -> gold-apricot-rose twilight afterglow transition; `shader-f16` (`cw_f`/`cw_vec3`) + `f32`, zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in every `smoothstep`, `0.28` HDR cap.
4. `packages/render/src/cirrus-wisps/pass.ts` — Auto-discovered `CirrusWispsPass` (`order = 390`), automatic `shader-f16` + `f32`, `createSharedColorPipelines`/`resolveSharedColorPipeline` + HiFi-TAA dynres-safe `applySharedColorViewport`, `ctx?.ring ?? this.#ring`, stale `#initToken` guard, clean `destroy()`.
5. `packages/render/src/cirrus-wisps/pass.test.ts` — Node unit & contract tests (discovery at `390`, midday + twilight + Option B even `6` & odd `3` activation, all skip gates, Option B window mask, `reducedMotion` `0`-byte freeze, WGSL safety + early-out ordering, coalescing + dynres + stale init + destroy, Rule-9 `measureBudget`).
6. `packages/render/src/cirrus-wisps/pass.browser.test.ts` — Real WebGPU Chromium tests verifying midday silver-white & twilight gold-apricot-rose filaments (`R/B` shift), Option B Window Strip 0 active & byte-identical (`bands = 6` vs odd `3`), Option B opposite Land Strip 1 exact `0`, Option B End-Cap disc exact `0`, `reducedMotion` `0`-byte freeze across `+400 s`, Option A / vacuum / deep-night `0`-draw skips, reversed-Z opaque terrain (`depth = 0.25`) exact `0` bleed, and `1080p high` warm CPU encode `<= 0.05 ms` (`isSoftwareWebGpuAdapter`-guarded).

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/cirrus-wisps/` — **PASS (`5` files, `0` errors, `0` warnings)**
- **TypeScript:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` rules incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- **Node Vitest (`src/cirrus-wisps/pass.test.ts`, `src/frame/passes.test.ts`):** **2/2 files, 8/8 PASS**
  - `packCirrusWispsInto`: `0.04367 ms` normalised (strictly `< 0.05 ms` real budget, `0.5 ms` CI cap)
- **Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cirrus-wisps/pass.browser.test.ts`):** **1/1 file, 2/2 PASS (`161 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, **`p95 = 0.0200 ms`**, **`f16 = true`**, **`software = false`** (`10x` under `<= 0.05 ms` real budget)

## Notes
- Strictly scoped inside `packages/render/src/cirrus-wisps/**` + this log file. Zero edits to `packages/core`, `clouds/`, `nacreous-clouds/`, `noctilucent-clouds/`, `lenticular-caps/`, other render passes, or `pnpm-lock.yaml`.
