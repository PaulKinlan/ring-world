# 2026-12-11 — `#5209` Ground cover through the year (`render-groundcover-seasons`)

**Tool / model:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
**Issue:** `#5209` (`Closes #5209`)
**Branch:** `antigravity/feat-5209-render-groundcover-seasons`
**Owns:** `packages/render/src/groundcover/**`
**Status:** Staged Draft PR (uses temporary mirror `GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL` matching `PR #5240` `#5207`; 1-line swap to `import { SEASON_LOOK_WGSL } from '../season-look/index.ts'` once `#5207` merges).

## What changed

1. **Seasonal helpers & CPU mirrors (`packages/render/src/groundcover/season.ts`):**
   - Added `GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL` mirroring `PR #5240`'s `SEASON_LOOK_WGSL` (`seasonLeaf`, `seasonTurnTint`, `seasonDryTint`, `seasonSnowOnFlat`, `seasonSnowLineM`, `seasonBloom`, `seasonPhase`) reading `@arcward/core` `FrameUniforms.season` / `seasonExtra`.
   - Exported groundcover seasonal thresholds (`GC_SNOW_FULL_BURIAL = 0.85`, `GC_SNOW_REED_FULL_BURIAL = 0.9`, `GC_SNOW_LITTER_BURIAL = 0.3`, `GC_SNOW_POLLEN_MAX = 0.1`, `GC_LEAF_POLLEN_MIN = 0.35`) and exact CPU mirrors (`groundCoverLocalSnow`, `groundCoverSnowVisibility`, `groundCoverClumpBuried`, `groundCoverStrawTint`, `groundCoverBloomAccent`, `groundCoverVertexSeasonColor`, `groundCoverPollenAllowed`) + canonical `GROUNDCOVER_SEASON_PRESETS`.
2. **Leaf habit packing (`packages/render/src/groundcover/species.ts`, `species.test.ts`):**
   - Consumed `leafHabitOf` from `@arcward/content` and encoded deciduous (`+widthScale`) vs evergreen (`-widthScale`) in the sign of `leafA.w` (zero uniform layout change, exact `abs(leafA.w) === widthScale` preserved).
3. **Compute scatter/cull seasonal terms (`packages/render/src/groundcover/scatter.wgsl`, `pass.ts`):**
   - Composed `GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL` after `FRAME_UNIFORMS_WGSL` in `buildGroundCoverScatterShaderWgsl` and `buildGroundCoverShaderWgsl`.
   - Early snow-burial fast-path cull before the 8-species loop when `localSnow >= 0.85` so deep winter costs less in compute and emits `0` buried clumps on flat meadows.
   - Height-aware snow shortening (`burialThreshold = clamp(0.55 + rawCellHeightM * 0.35, 0.55, 0.85)`) feeding into `cellHeightM >= 0.015` culling and smooth `clumpFade` attenuation (automatically mirrored into `vsPrepass` via `inst.rootAndHeight.w` with `@invariant` depth parity).
   - Brightness-matched straw tinting (`seasonDryTint` + dormant `1 - seasonLeaf()` weighted `0.72` deciduous / `0.22` evergreen), spring `bloom` patch expansion and `bloomAccent` lift, and winter culling/shortening for shoreline reeds, fallen litter, and floating pollen flecks.
   - Strict neutral identity (`leaf = 1`, all other lanes `0`) skips every seasonal branch for bit-exact parity with existing groundcover goldens.
4. **Vertex blade colour accents (`packages/render/src/groundcover/groundcover.wgsl`):**
   - Spring flower tips (`smoothstep(0.55, 0.96, lv) * bloomAccent * seasonBloom()`) and snow-edge root frosting (`(1 - smoothstep(0, 0.70, lv)) * localSnow * 0.72`) gated on `> 1e-5` so neutral frames pay zero extra ALU.
5. **Tests (`packages/render/src/groundcover/season.test.ts`, `pass.browser.test.ts`):**
   - Pure-Node tests (`season.test.ts`, `5/5` in `3 ms`) verifying neutral bit-exact identity, dry + dormant deciduous/evergreen straw shift, spring flower tip lift, shallow snow shortening, deep winter flat-ground full burial vs steep-slope snow shedding, and WGSL/TS constant parity + zero `pow()`.
   - WebGPU browser test (`pass.browser.test.ts`) verifying neutral golden unchanged, spring bloom visual delta, dry summer R/G shift, shallow snow thinning, deep winter `readClumpCount() === 0` on flat meadow, and surviving steep-slope tufts.

## Checks run

- `pnpm --filter @arcward/render lint` (`biome check .`) — PASS (`1,220` files, `0` warnings)
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/` — PASS (`5/5` files, `37/37` tests in `342 ms`)
- `pnpm check --browser=none` — PASS
- Real-GPU Metal 3 timing, `pass.browser.test.ts`, and `docs/log/ui/` screenshots — pending `PR #5240` (`#5207`) merge + `[chromium-slot]` turn (labelled `needs-gpu-check`).

## Post-`PR #5240` Unblock (`origin/main` `5114f4ef3`)

- Deleted temporary `GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL` and duplicated constants from `packages/render/src/groundcover/season.ts`.
- Wired `packages/render/src/groundcover/pass.ts` directly to `import { SEASON_LOOK_WGSL } from '../season-look/index.ts'` and `packages/render/src/groundcover/season.ts` directly to `SEASON_LUMA`, `SEASON_STRAW`, `SEASON_DRY_MAX`, `SEASON_SNOW_UP_EDGES`, `SEASON_SNOW_SLOPE_EDGES`, `seasonDryTintCpu`, `seasonSnowOnFlatCpu`, and `smoothstepWgsl` from `../season-look/index.ts`.
- Verified `src/groundcover/` Node tests (`5/5`, `37/37` PASS) and off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none` before `[chromium-slot]` Metal 3 browser pass.

## Real Apple Metal 3 Verification (`apple / metal-3`)

- Switched `packages/render/src/groundcover/pass.browser.test.ts` to call canonical `Renderer.setSeasonLook()` directly (deleting temporary `attachUniformSeason` helper) and measure dry-summer warm straw `R/G` shift (`> +0.08`) over changed grass pixels.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts`: **12/12 PASS** in `6.88 s` on Apple Metal 3 (`gpu.groundcover` 1080p high: `p50 = 0.5503 ms`, `p95 = 1.2394 ms`, `0` errors; deep-winter flat clump count `0`, steep-slope winter survival PASS).
