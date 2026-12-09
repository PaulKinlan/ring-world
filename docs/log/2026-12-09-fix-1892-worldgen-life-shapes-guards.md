# 2026-12-09 — Fix #1892: `worldgen/life/shapes` `MeshBuilder(0)` infinite loop, `norm3`/`clampFrom`/`finalize`/`appendWasmBatch` & foliage guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1892
**Branch:** `antigravity/fix-1892-worldgen-life-shapes-guards`

## What changed
*(Strictly inside `packages/worldgen/src/life/shapes/{geom.ts,foliage.ts,grow.test.ts}`; `shapes/wasm/` left untouched for `@contracts`.)*

- **`packages/worldgen/src/life/shapes/geom.ts`**:
  - Fixed **infinite loop** when `new MeshBuilder(0, 0)` (or negative/`NaN` initial capacities) grew via `while (nextCap < needed) nextCap *= 2` (`0 * 2 === 0`); sanitized `initialVerts`/`initialIndices` to `>= 1` and guarded `ensureVerts`/`ensureIndices` against `<= 0`/non-finite `extra` and zero capacities.
  - Guarded `norm3()` with `!Number.isFinite(lSq) || lSq <= 1e-16` so `NaN` and overflowing (`1e200`) vectors return the finite fallback `{ x: 0, y: 1, z: 0 }` instead of `{ x: NaN, y: NaN, z: NaN }`.
  - Required `Number.isInteger(radialSides) && radialSides >= 3` and non-null `rings` in `emitTube()`.
  - Hardened `clampFrom()` against negative `maxR` (which previously squared to `maxRSq > 0` and flipped `x`/`z` negative via `k < 0`) and non-finite `fromVertex`/`maxY`/`maxR`.
  - Guarded `finalize()` against non-finite or non-positive `targetHeightM` (keeping scale `1`).
  - Validated non-negative integer `vDelta`/`iDelta` and source TypedArray lengths in `appendWasmBatch()`.
- **`packages/worldgen/src/life/shapes/foliage.ts`**:
  - Guarded null/undefined `bounds` in `clampLeafPos()` and `emitFoliageSites()`.
  - Rejected unknown runtime `leafKind` cleanly (matching `'card' | 'needle' | 'frond'`) and handled sparse/null `sites` entries without throwing.
- **`packages/worldgen/src/life/shapes/grow.test.ts`**:
  - Added regression tests covering all 6 failure modes (`#1892`).

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS.
- `biome check packages/worldgen/src/life/shapes`: PASS (`13` files, `0` issues).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/shapes/`: **3/3 files, 17/17 tests PASS** (`2.85 s`; `golden.test.ts` bit-exact; 0-ULP WASM/TS parity across all species & variants; `growTree WASM = 0.2378 ms/tree` vs `TS = 0.4171 ms/tree`, `1.75x`).
