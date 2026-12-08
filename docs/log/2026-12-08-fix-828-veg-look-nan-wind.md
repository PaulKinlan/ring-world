# 2026-12-08 — Fix WGSL NaN/Infinity wrap leak and duplicate `windAt` in `vegetation-look` (`#828`)

Tool/model: `[antigravity hydrogen-l-tf-high]`

## What changed
- `packages/render/src/vegetation-look/wind.wgsl`:
  - Fixed `windWrapPeriod` (`select(0.0, w, w >= 0.0 && w < period)`) so IEEE-754 `NaN` (from `NaN` or `±Infinity` inputs) falls back to `0.0` instead of escaping `w >= period || w < 0.0` (`false` for `NaN`).
  - Extracted `windOffsetFromSample` so `windTreeDisplacement` evaluates `windAt(worldSU, wind)` once instead of twice (shared between base trunk/crown sway and leaf flutter).
- `packages/render/src/vegetation-look/foliage.wgsl`:
  - Fixed `foliageWrapCoord` (`select(0.0, w, w >= 0.0 && w < FOLIAGE_CLUMP_PERIOD)`) with the same `NaN`/`±Infinity` guard before `u32(fx)` hashing.
- `packages/render/src/vegetation-look/wind.ts`:
  - Extracted private `windOffsetFromSample` mirror so CPU `windTreeDisplacement` matches the single-sample structure of WGSL.
- `packages/render/src/vegetation-look/vegetation-look.test.ts` & `packages/render/src/vegetation-look/vegetation-look.browser.test.ts`:
  - Added Node and Metal 3 WebGPU compute parity assertions covering `NaN` / `+Infinity` `worldPos` and `wind[3]` inputs (`windWrapPeriod`, `foliageWrapCoord`, `windTreeDisplacement`).

## Checks
- `pnpm --filter @arcward/render exec vitest run --project node src/vegetation-look/`: `1` file, `12/12` passed (`5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/vegetation-look/vegetation-look.browser.test.ts`: `1` file, `2/2` passed (`357 ms` tests, `1.27 s` total on Metal 3).
- `pnpm exec biome check packages/render/src/vegetation-look/`: `6` files checked, `0` errors.
- `pnpm exec turbo run typecheck lint --affected`: `4/4` passed (`899 ms`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
