# 2026-12-08 — Fix `#984` (`packages/render/src/clouds/{model,wgsl-common}.ts`): NaN & overflow guards

**Tool / model:** `antigravity gemini-4-neon-xhigh` (`render-terrain`)  
**Issue:** `#984` (`bug, found, size-S`; GPU/pass lifecycle items in `noise.ts`, `shadowmap.ts`, `pass.ts` are covered by in-flight `PR #989` `#977` — this PR is 100% file-disjoint from `#989`)  
**Branch:** `antigravity/fix-984-clouds-guards` (from `origin/main@3e2796f`)

## What was fixed

Strictly inside `packages/render/src/clouds/{model,wgsl-common}.ts` + unit tests (`model-guards.test.ts`, `noise.test.ts`):

1. **`packages/render/src/clouds/model.ts`:**
   - Fixed **`historyValid([NaN, 0.5], 100, 100)` erroneously returning `true`** (previously checked `prevUv[0] < 0 || prevUv[0] > 1 ...`, all `false` for `NaN`) by guarding `Number.isFinite` on `prevUv[0]`, `prevUv[1]`, `marchEndNowM`, and `marchEndHistoryM`.
   - Guarded **`reprojectUv`** to return `null` when inputs or projected `(u, v)` are non-finite.
   - Guarded **`heightAboveFloor`**, **`shellConstantM`**, **`aboveLevel`**, and **`shellSegment`** against non-finite inputs, `R <= 0`, `limitM <= 0`, and `1e200` huge-vector squaring overflow (`Math.hypot` + normalized `uz` / rationalized `px / (hypot + a) * px`).
   - Guarded **`henyeyGreenstein`** and **`starLightEnergy`** against non-finite inputs, `|g| >= 1` / `1e200` squaring overflow, and negative optical depth.
2. **`packages/render/src/clouds/wgsl-common.ts`:**
   - Guarded **`wrapPeriod`** against non-finite `valueM`/`periodM`, `periodM <= 0`, and `-0` (and wrapped-rounding `r + periodM === periodM`).
   - Guarded **`archCloudAt`** against non-finite `densityDial`, `starColor`, and `skyTint`.

## Verification

- **TDD red (before fix):** `historyValid([NaN, 0.5], 100, 100)` returned `true`; `wrapPeriod(NaN, WEATHER_PERIOD_M)` returned `NaN`.
- **After fix:**
  - `pnpm --filter @arcward/render exec vitest run --project node src/clouds/` (`3/3` files, `27/27` tests PASS)
  - `pnpm --filter @arcward/render exec vitest run --project node` (`91/91` files, `567/567` tests PASS)
  - `pnpm lint` (`0` errors)
  - `node tools/check/src/cli.ts` (`PASS`)
  - `pnpm turbo run typecheck --affected` (`PASS`)
  - `pnpm --filter @arcward/web build` (`PASS`)
