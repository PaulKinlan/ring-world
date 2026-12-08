# 2026-12-08 — Guard `waterfalls/features.ts` non-finite inputs and add `fsBillboard`/`fsVolume` shader fast-paths (`#863`)

Tool/model: `[antigravity hydrogen-l-tf-high]`

## What changed
- `packages/render/src/waterfalls/features.ts`:
  - Guarded `waterfallWidthM`, `waterfallChuteRunM`, `wrapFeaturePosition`, `normaliseFlowDir`, `networkFeaturesToWaterfalls` (including `ringCircumferenceM <= 0`, non-finite `originS`/`originU`/`halfWidthM`, `sRelM`/`uRelM`/`dropM`/`dischargeM3s`, and `resolveLipH`), and `createRapidsBoostAt` (including invalid circumference, malformed features, and non-finite `(s, u)` queries) against `NaN`/`±Infinity` and zero-circumference `floorMod` errors.
- `packages/render/src/waterfalls/waterfalls.wgsl`:
  - `fsBillboard`: added early margin `discard` (`softRadial * maxAlphaScale <= 0.003`) before `cos`/`sin`/`fbm2W` and `readSceneDistM` (`textureLoad(depthTex)`).
  - `fsVolume`: simplified `(accumLight / max(alpha, 1e-4) * in.atmos.w + in.atmos.xyz) * alpha` to `accumLight * in.atmos.w + in.atmos.xyz * alpha`, eliminating a redundant division and multiply per fragment.
- `packages/render/src/waterfalls/features.test.ts`:
  - Added `#863` regression test covering non-finite inputs, zero circumference, and fallback `resolveLipH` / `resolveFlowDir`.

## Checks
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/`: `5/5` files, `20/20` passed (`303 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts`: `1/1` file, `5/5` passed (`781 ms` tests, `1.75 s` total on Metal 3; `waterfalls-128x72.json: 0.14% pixels differ`).
- `pnpm exec biome check packages/render/src/waterfalls/`: `14` files checked, `0` errors.
- `pnpm exec turbo run typecheck lint --affected`: `6/6` passed (`929 ms`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
