# 2026-12-09 — Remaining `@arcward/worldgen` Runtime Guards

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-worldgen-remaining-runtime-guards`
- **Issue:** `Refs #1644`
- **Scope:** Runtime files in `packages/worldgen/src/{caves,ecology,features,life,overview,volume,weather}/` plus dedicated regression suite `packages/worldgen/src/remaining-guards.test.ts`.

## Audit & Changes

Audited the 7 non-terrain runtime subfolders under `packages/worldgen/src/`:
- Confirmed prior waves already hardened `caves/{sdf,entrances}.ts`, `features/walking.ts`, `volume/{raycast,field}.ts`, `overview/{overview,inland-water,plants/apply,plants/palette}.ts`, `life/placement/place.ts`, `life/tree-of-life/biosphere.ts`, and `ecology/{grid,codec}.ts`.
- Fixed remaining runtime input/edge-case hazards:
  1. `packages/worldgen/src/ecology/season.ts`
     - `deriveSeasonCycle(spec)`: validates `spec`, `typeof spec.seed === 'bigint'`, and `spec.light` (`RangeError` on missing/malformed inputs), and uses optional chaining on `spec.light.{orbit,plates,artificial}` so partial/missing lighting sub-objects fall back safely.
     - `evalSeasonForcing(cycle, stepIndex, stepGameS, out)`: validates `cycle` and `out` (`RangeError`) and normalizes `-0` `stepIndex` to `+0`.
  2. `packages/worldgen/src/weather/field.ts`
     - `getWeatherState(ctx)`: validates `ctx`, `ctx.spec`, `typeof ctx.spec.seed === 'bigint'`, and finite positive ring dimensions (`RangeError`), sanitizes `gravityG` before `Math.max(0.05, ...)` so `NaN` gravity does not poison `scaleHeightM`, and safely handles nullish/partial `ctx.spec.atmosphere?.haze`.
     - `weatherInto(...)`: guards nullish/non-object `out`, `pos`, and `light` hints.
     - `sampleWeatherBand(...)`: validates `outCloud instanceof Uint8Array` and `outPrecip instanceof Uint8Array` (`RangeError`).
  3. `packages/worldgen/src/life/shapes/grow.ts`
     - `growTree(...)`: validates `species` object, `typeof ringSeed === 'bigint'`, and `species.heightM` array with at least 2 entries (`RangeError`).
  4. `packages/worldgen/src/volume/codec.ts`
     - `encodeVolumeChunk` / `decodeVolumeChunk`: normalizes `-0` chunk coordinate `cs` to `+0`.
- Added `packages/worldgen/src/remaining-guards.test.ts` covering all fixes above.

## Verification

- `pnpm --filter @arcward/worldgen exec biome check .` — passed (`Checked 304 files`, 0 errors).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — passed (0 errors).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/remaining-guards.test.ts` — passed (`4/4` tests).
- `pnpm --filter @arcward/worldgen exec vitest run --project node` — passed (`67 passed | 1 skipped (68)` files — pre-existing `src/overview/picture.test.ts` skipped; `393 passed | 1 skipped (394)` tests).
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
