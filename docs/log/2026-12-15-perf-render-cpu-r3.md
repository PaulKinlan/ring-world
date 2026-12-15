# 2026-12-15 perf-render-cpu-r3: hoist & pack models.cullPack TS fallback and #markMacroBuckets

Who: `[antigravity render-taa]`. Issue #6686 (Refs #5376).

Started on `origin/main@2593323d3`.

## Root cause & optimization target

Profiling `pnpm --filter @arcward/render bench` across `encode-and-cull.bench.ts` and `particles-and-wildlife.bench.ts` on `origin/main@2593323d3` identified **`models.cullPack 4096`** (`ts = 1.2123 ms`, `wasm = 0.1393 ms`, `speedup = 8.70x`) as the #1 remaining per-frame CPU hot path:

1. **`packages/render/src/models/pass.ts` (`#prepareTs`, `1.2123 ms` per frame)**:
   - Invoked `projectedSizePx(r, dist, fov, heightPx)` `4,096` times/frame (recomputing `1 / Math.tan(0.5 * fov)` on every instance).
   - Invoked `pickLod(...)` (`bandRatio(bandOctaves)`, `thresholds` property lookup, `LodPick` object writes) and `this.#modelRadius(mi, getModel, store)` `4,096` times/frame.
   - Wrote 4 separate per-instance arrays (`#instLod`, `#instOther`, `#instWeight`, `#instVisible`), re-derived class/bucket indices in Pass 2, and called `ditherKeepRange` + `#writeEntry` (`8` `#bucketFill` index lookups) per emitted copy.
   - Accessed `MODEL_INSTANCE_STRIDE` / `MODEL_INSTANCE_FIELD` inside inner per-instance loops (`#markMacroBuckets`, `#tagRoles`, `#prepareTs`) triggering ESM live-binding getter overhead and redundant `Math.max` / `clear * clear` multiplications in `#markMacroBuckets` (`~0.10 ms/frame` even on the WASM path).

## Changes (strictly inside `packages/render/src/models/**`)

- **`packages/render/src/models/cull-pack-ts.ts` (`309 <= 600` LOC, new)**:
  - Extracted zero-allocation `cullAndCountModelsTs` + `packModelsEntriesTs` operating on caller-owned `ModelsCullPackTsScratch`.
  - Hoists `focal`, `edge`, `invEdge`, `invTwoBand`, and 3-level thresholds (`t0Hi/Lo`, `t1Hi/Lo`) outside the `n`-instance loop; caches `STRIDE`, `LOD_COUNT`, and `F_X..F_FADE` as module-local constants.
  - Fast-paths `radiusKnown[mi] === 1` without calling `#modelRadius`; packs `(WORD_SKIP | WORD_HAS_OTHER | WORD_HAS_OTHER_VIS | WORD_VISIBLE | domBucket)` into a single `Uint16Array`; pre-scales `bucketFill[b]` by `STRIDE` (`8`) during prefix sums; and inlines `ditherKeepRange` + flat output writes in Pass 2.
- **`packages/render/src/models/pass.ts` (`2,084` LOC, `-85` lines under `2,169` god-file allowlist)**:
  - Delegates `#prepareTs` to `cullAndCountModelsTs` / `packModelsEntriesTs` via `#tsScratch` and pre-bound `#resolveRadius`, removing `#staging`, `#instLod`, `#instOther`, `#instWeight`, `#instVisible`, `#pick`, `#range`, and `#writeEntry`.
  - Caches `INSTANCE_STRIDE` + `MACRO_CLEAR_MIN_SQ` (`100.5^2`) in `#markMacroBuckets` / `#tagRoles`, eliminating live-binding getter reads and early-exiting instances closer than `100.5 m` without `scale` / `clear` multiplication on both TS and WASM paths.
- **`packages/render/src/models/cull-pack-ts.test.ts` (`149 <= 600` LOC, new)**:
  - Verifies exact parity vs `lod.ts` (`projectedSizePx`, `pickLod`, `ditherKeepRange`) across 2-level (`[80]`), 3-level (`[160, 40]`), `band=0`, inside-sphere `dist <= r`, lazy radius resolution, `NaN` position, negative scale, `fade=0`, behind-camera cull, and empty `maxModel=-1` boundary.

## Benchmarks & Tests (`origin/main@2593323d3` -> this branch)

| Benchmark (`pnpm --filter @arcward/render bench`) | Baseline (`origin/main@2593323d3`) | After (`antigravity/perf-render-cpu-r3`) | Speedup |
| --- | --- | --- | --- |
| `models.cullPack 4096 (TS)` | `1.2123 ms` | **`0.1146 ms`** | **`10.58x`** |
| `models.cullPack 4096 (WASM)` | `0.1393 ms` | **`0.0437 ms`** | **`3.19x`** (`2.62x` vs after-TS) |

- `pnpm --filter @arcward/render exec vitest run --project node src/models/cull-pack-ts.test.ts src/models/wasm.test.ts src/models/pass.test.ts src/models/lod.test.ts`: `4/4` files, `33/33` tests passed (`[render-models-wasm] 2,000 instances preparePrepass norm=0.0325ms, 10xLimit=2.50ms`).

## Checks

- `npx biome check packages/render/src/models`: PASS (`47` files, `0` warnings, `0` errors).
- `pnpm --filter @arcward/tool-check test` (`370be20b6`): PASS (`31/31` files, `232/232` tests, incl. `dead-code`, `max-loc`, `no-model-names`).
- Stage 1 (`pnpm check --strict --browser=none` on `370be20b6`): **`pnpm check passed on 370be20b6 in 38 s`** (`repo checks: passed in 3.9 s`, `7/7` tasks, `@arcward/render:test:node` `340/340` / `2,512/2,512`, `@arcward/web:test:node` `475/475` / `2,901/2,901`, `bundle-budget: passed`).
- Stage 2 (`14db5c8e8`, merged `origin/main@7acc68213`):
  - `Workers Builds: arcward`: `completed / success` (`152947121627`).
  - `pnpm check --strict`: **`pnpm check passed on 14db5c8e8 in 60 s`** (`repo checks: passed in 4.7 s`, `@arcward/web:build` + `bundle-budget: passed`, full `@arcward/render:test:browser` **`186 passed | 1 skipped (187)`** files / **`576 passed | 1 skipped (577)`** tests in `50.1 s`, `0` failures, `0` reruns).
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`, `14db5c8e8`): **`17/17` passed in `25.99 s`** (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.57%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `1.13%`).
- Exact-head `pnpm check --strict` receipt on the final docs-log commit posted on `PR #6687`.
