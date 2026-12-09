# 2026-12-09 — Harden `@arcward/worldgen` `water/network` packing, features, lakes, crossings & preview guards

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/fix-worldgen-water-network-guards`

## What changed

Hardened all non-WASM entry points in `packages/worldgen/src/water/network/` while keeping every golden fingerprint bit-for-bit identical:

1. **`packages/worldgen/src/water/network/features.ts` (`findFeatures`)**:
   - Guarded nullish/degenerate `Build` (`n <= 0`, `nx <= 0`, `cellM <= 0`) upfront.
   - Guarded `d < 0 || d >= b.n` in the feature-run foot loop (previously `b.level[-1] = undefined` produced `NaN` drops and negative `centreS(-1)` coordinates) and skipped non-finite drops/discharges.
   - Added upper bounds `x.cell < b.n` and `cascadeCell < b.n` on crossing waterfalls and rim cascades.
2. **`packages/worldgen/src/water/network/pack.ts` (`packNetwork`, `unpackNetwork`)**:
   - Validated non-null `net`, uint32 `provinceId` (`0..0xffff_ffff`), float32 round-trip validity of `cellM` (`Math.fround(cellM)` rejecting `1e-46` underflow to `0` and `1e40` overflow to `Infinity` so `packNetwork` never emits a buffer `unpackNetwork` rejects), non-null typed-array/array fields & lake polygons, uint32 section counts, and safe-integer total byte length.
   - Wrapped `new DataView(buf)` in `unpackNetwork()` with `try/catch` to raise `RangeError` cleanly on detached `ArrayBuffer`s.
3. **`packages/worldgen/src/water/network/preview.ts` (`renderNetwork`)**:
   - Guarded nullish `net`, `nx <= 0 || ny <= 0` (previously `maxSide / 0 = Infinity` -> `width = 0 * Infinity = NaN`), non-finite/non-positive `maxSide` and `cellM`, `landColour(NaN)`, `qMin <= 0` (`qMax / 0` / `0 / 0` `NaN` stroke radius), invalid `code` (`< 0 || >= 8`), and OOB `c.cell >= nx * ny`.
4. **`packages/worldgen/src/water/network/lakes.ts` (`evaporationM`, `terminalLakes`, `terminalLakesTs`, `finishLakes`)**:
   - Guarded `evaporationM(NaN)` / `±Infinity` (`-> 2.2` instead of leaking `NaN`).
   - Guarded nullish/empty `Build`, empty/OOB basins (`size <= 0`, `seed < 0 || seed >= b.n`), non-positive `cellArea`, non-finite `qIn`/`target`, and missing `b.lakeOutlet[raw]`.
5. **`packages/worldgen/src/water/network/crossings.ts` & `network.ts`**:
   - Guarded nullish `ctx`, non-integer/negative `idA`/`idB`/`provinceId` (preventing LRU cache key pollution in `packedWaterNetwork`), degenerate `circumferenceM <= 0`, and inverted `lo > hi` crossing height clamps.
6. **Tests (`network.test.ts`, `preview.test.ts`)**:
   - Added deterministic regression tests covering every guard and verified bit-exact golden hashes.

## Verification

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/worldgen typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/worldgen exec biome check src/water/network/`: PASS (`18` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/network/golden.test.ts src/water/network/preview.test.ts src/water/network/network.test.ts`: PASS (`3/3` files, `24/24` tests; `golden.test.ts` 100% bit-exact; `1.8–5.5 ms/province` vs `50 ms` budget)
