# 2026-12-08 — Optimize `worldgen/volume` `sweepCapsule` & density sampling (`Closes #1085`, `Refs #1039`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]`
- **Branch:** `antigravity/perf-1085-volume-sweep`
- **Issues:** `Closes #1085`, `Refs #1039`

## Problem

In `#1039` (`issuecomment-7539445051`), `[claude planning]` noted that the `#861` volume `sweepCapsule` test (`packages/worldgen/src/volume/guards.test.ts`) ran at ~`290 ms` normalised on CI against its `100 ms` real budget. On `origin/main@b219dce4` locally (Apple Silicon, `runnerFactor = 1.00`), the baseline measured **`103.42 ms`**, already over the `100 ms` real budget.

## Root Causes & Changes

All changes stay strictly inside `packages/worldgen/src/volume/` (zero `packages/core`, `packages/worldgen/src/index.ts`, or lockfile edits):

1. **Density-only sampling (`packages/worldgen/src/volume/field.ts`):**
   - Added internal `sampleDensityAt(ctx, store, ts0, s, u, h, knownGroundH?, knownFoundationH?)` bit-exact with `sampleVolumeInto(...).densityM`, avoiding `materialAt` (**5× `heightAt`**) and `subsurfaceMaterialAt` on density-only callers (`ground.ts`, `raycast.ts`).
   - Reused `column-cache.ts` (`getColumnSlice`) for the 4 enclosing integer voxel ground heights (`g00..g11`) whenever an edited chunk is hit (with safe-integer & local-index guard falling back to `columnHeight`), in both `sampleDensityAt` and `sampleVolumeInto`.
   - Deferred `baseFoundationHeightAt` past `w === 0` and skipped it when `blended >= VOLUME_BAND_M || blended >= baseD` (since `f <= g` always implies `min(VOLUME_BAND_M, f - h) <= min(VOLUME_BAND_M, baseD)`).
2. **MRU fast-path in `packages/worldgen/src/volume/column-cache.ts`:**
   - Stored `{ map, lastCs, lastCu, lastSlice }` inside the existing `WeakMap<RingContext, ...>` so repeated queries to the active `(cs, cu)` column return in O(1) with zero string allocation or `Map` delete/set churn.
3. **Foundation shortcut in `packages/worldgen/src/volume/foundation.ts`:**
   - Short-circuited `baseFoundationHeightAt` in `subsurfaceMaterialAt` when `foundationH === undefined` and `h > g + FOUNDATION_SHELL_MARGIN_M || (h >= g - SURFACE_SKIN_DEPTH_M && (ctx.foundationBandM <= 0 || g > ctx.foundationBandM))` (mathematically guaranteed above the foundation shell since `f <= g`, and `f <= g - 3` whenever `ctx.foundationBandM <= 0 || g > ctx.foundationBandM`). Also passed `surfaceMat` into `baseFoundationHeightAt`.
4. **Per-column cache + open-air skip in `packages/worldgen/src/volume/ground.ts`:**
   - Switched `heightAt`, `gradAndNormalInto`, and `spherePenetrationInto` to `sampleDensityAt`, forwarding precomputed `baseH`/`foundH` in `heightAt` and `knownGroundH` for vertical finite-difference & vertical-normal bisection probes.
   - Cached per-column `(cachedTs0, cachedS, cachedU) -> (cachedGroundH, cachedMinCh, cachedMaxCh)` across all `probeCount` probes and repeated same-column steps in `sweepCapsule`, with an O(1) open-air break when `cachedGroundH - (curH + r) < openAirSkipD` and `(!colHasEdits || ch0(curH + r) > cachedMaxCh)`, plus per-probe `noEditsAtPh` short-circuiting.
5. **Density-only march & bisection in `packages/worldgen/src/volume/raycast.ts`:**
   - Replaced `sampleVolumeInto` with `sampleDensityAt` in the sphere-trace march and 20-step bisection, resolving `material` via `sampleVolumeInto` once on a confirmed hit.
6. **Regression tests (`packages/worldgen/src/volume/guards.test.ts`):**
   - Added bit-exact `sampleDensityAt` vs `sampleVolumeInto` parity checks across floating fills, dug pits, foundation clamps, `ts0 = 0` seam wrap, and untouched terrain, plus a deterministic diagonal multi-chunk extreme-displacement `sweepCapsule` budget check via `measureBudget`.

## Measurements (`measureBudget`, Apple Silicon, `runnerFactor = 1.00`)

| Benchmark | Before (`b219dce4`) | After | Real Budget |
| --- | --- | --- | --- |
| `#861` `sweepCapsule` extreme displacement + probe cap (`guards.test.ts`) | `103.42 ms` (`290 ms` CI) | **`0.10 ms`** (`0.10 ms` norm) | `< 100 ms` |
| `#1085` diagonal extreme `sweepCapsule` across 512 distinct columns (`guards.test.ts`) | — | **`2.15 ms`** (`2.15 ms` norm) | `< 100 ms` |
| `untouchedSample` `dispatchOverhead` (`volume.test.ts`) | `4.32 us` (`10.50 us` total) | **`0.32 us`** (`6.58 us` total; `-0.26 us` in full suite) | `<= 0.5 us` |
| `applyBrush(r=4)` (`volume.test.ts`) | `0.309 ms` | **`0.258 ms`** | `2 ms` |
| `fillPaddedChunk(18^3)` warm (`volume.test.ts`) | `0.211 ms` | **`0.195 ms`** | `1.5 ms` |

## Verification

- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/guards.test.ts src/volume/volume.test.ts` — `2/2` files, `18/18` tests PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node` — `31 passed | 1 skipped (32)` (`202 passed | 1 skipped (203)`, pre-existing `overview/picture.test.ts` skip)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected` — `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`)
- `pnpm --filter @arcward/web build` — `465` modules transformed, built in `430 ms`
- `grep -rn "performance.now()" packages/worldgen/src/volume/*.test.ts` — `0` matches
