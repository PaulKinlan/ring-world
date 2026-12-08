# 2026-12-08 — `m2-digging-volume` (staged draft implementation)

- **Tool / model:** Antigravity (`auto`), worker `worldgen-terrain`
- **Branch:** `antigravity/m2-digging-volume` (branched off green `f17123d`; `origin/main` held while `main-red #501` is open)
- **Spec:** `docs/tasks/m2-digging-volume.md` (pending docs-only `PR #498`)
- **Status:** Draft PR — pure `@arcward/worldgen` library staged in parallel with zero runtime side effects and zero edits outside `owns`; remains draft until `PR #498` merges, its tracking issue is opened/linked, `main-red #501` closes, and any upstream export line additions in `packages/worldgen/src/index.ts` are merged cleanly.

## What was implemented

- `packages/worldgen/src/volume/types.ts` — shared constants (`16³` storage chunks, `1 m` base voxels, `VOLUME_PAD = 1`, `VOLUME_BAND_M = 2`, symmetric `Int8` quantisation `[-127, 127]`, `VOLUME_MATERIAL_INHERIT = 0xff`, format version `1`), public TypeScript interfaces (`VolumeStore`, `VolumeBrushOp`, `VolumeEditResult`, `PaddedChunkOptions`, `PaddedChunkField`, `VolumeSample`, etc.), and exact float64 circumferential coordinate helpers safe at `presets.great` (`cs ~ 3.75e11`, zero 32-bit bitwise wraps).
- `packages/worldgen/src/volume/foundation.ts` — tunable design-10 proposed foundation cover envelope (`3–12 m` seabed, `50–300 m` plain, up to `1800 m` mountain bulge thinned on steep 6-octave regional ridge slope; regional slope skipped lazily when `ctx.foundationBandM <= 0 && groundH <= 350`), `baseFoundationHeightAt`, `foundationHeightAt`, `solidSurfaceMaterial` (substituting `ctx.materialIds.sand` when `materialAt` returns `ctx.materialIds.water` so submerged sea/lake/river beds carry solid sediment classification separate from water occupancy), and `subsurfaceMaterialAt`.
- `packages/worldgen/src/volume/field.ts` — `baseDensityAt`, zero-alloc `sampleVolumeInto` (positive-solid SDF, outward normals along `-grad`; matches exact analytic `heightAt - h` on untouched cells and whenever all 8 enclosing corners are unmodified even inside an edited `16³` chunk, blending $C^0$-continuously via `w = trilinear(editedMask)` into trilinear stored narrow-band SDF near edited corners to avoid quantisation cliff jumps across chunk boundaries while keeping deep cavities exact in `[-2, 2] m`), and column-cached `fillPaddedChunk(ctx, store, key, out?, opts?)` supporting arbitrary positive integer `spanVoxels` and `lod: 0 | 1` (e.g. `{ spanVoxels: 32, lod: 0 }` near and `{ spanVoxels: 16, lod: 1 }` far for a shared `32 m` footprint in `m2-digging-mesh`) with reusable output buffers.
- `packages/worldgen/src/volume/store.ts` — `createVolumeStore(ctx)` sparse map keyed by canonical wrapped `(cs, cu, ch)` plus per-column `(cs, cu)` min/max `ch` occupancy tracking; deterministic `applyBrush` for `dig`, `fill`, `flatten`, and pre-brush-snapshot `smooth`; strict unbreakable foundation clamp (reporting `hitFoundation` / `clampedVoxels` without materialising untouched sub-foundation chunks); player `fill` of `ctx.materialIds.foundation` clamped to `rock`; lazy `materialOverride` allocation (`4,096 B` SDF-only, `8,192 B` with override); automatic pruning of chunks restored to the base field; `packChunk` / `unpackChunk` with sub-foundation and material re-clamping.
- `packages/worldgen/src/volume/codec.ts` — versioned 24-byte little-endian binary header + `i8[4096]` SDF + optional `u8[4096]` material override (`4,120 B` / `8,216 B`), throwing `RangeError` on bad length, version, flags, reserved bytes, or non-safe `cs`, and clamping `-128 -> -127`.
- `packages/worldgen/src/volume/ground.ts` — `groundWithVolume(ctx, store, base?)` delegating untouched columns and swept capsule AABBs straight to `groundFor(ctx)`, with bisected downward surface scans and substepped multi-probe capsule SDF push-out inside edited spans.
- `packages/worldgen/src/volume/raycast.ts` — `raycastVolume(ctx, store, start, dir, maxDistM)` delegating untouched intervals to `raycastGround` and sphere-tracing + 20-iteration bisecting edited chunk slab spans (wrapped via `deltaPosS`).
- `packages/worldgen/src/volume/column-cache.ts` — bounded 64-entry per-`RingContext` `WeakMap` LRU cache of immutable `16 × 16` base terrain columns (`ground`, `waterSurface`, lazily computed `foundation`, and lazily computed solid `surfaceMat`) batched with `gatherRegion` + `carveInSet`; `fillPaddedChunk` reads cached interior slices via `getColumnSlice` and non-populating `peekColumnSlice` for the 1-voxel ghost apron (falling back to a single batched `gatherRegion` only for uncached edge voxels) so cold and warm bakes both avoid thrashing adjacent unedited columns and untouched worlds allocate zero cache entries.
- `packages/worldgen/src/volume/index.ts` and additive single-line re-export in `packages/worldgen/src/index.ts`.
- `packages/worldgen/src/volume/volume.test.ts` — 10 deterministic Node unit tests covering symmetric quantisation, zero-alloc untouched parity, foundation cover bounds & submerged solid-material fallback & `ts0 = 0` periodicity across all 5 ring presets, deterministic brush packing & invalid-input rejection, unbreakable foundation & player `foundation` fill clamping, `presets.great` `ts0 = 0` wrap + `32³` (`lod: 0`) / `16³` (`lod: 1`) shared-32m buffer reuse + unedited-corner analytical identity & chunk-face continuity, auto-pruning restored chunks, codec round-trip / malformed `RangeError` / tampered sub-foundation re-clamp, `groundWithVolume` + `raycastVolume` pits/overhangs/tunnels, and provisional performance budgets.

## Checks & measurements (`node`, Mac, off GPU)

- `pnpm exec biome check packages/worldgen/src/volume/ packages/worldgen/src/index.ts` — PASS (`10` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/volume.test.ts` — PASS (`10/10`, `2.46 s`).
- Verbatim provisional benchmark output (`src/volume/volume.test.ts`, r2 after `column-cache.ts`, digging `4` active chunks = `16,384 B`):
  - `foundationHeightAt`: `8.94 us` (provisional spec budget `2 us`; within 10× CI guard `20 us`; dominated by per-query `heightAt` full-octave terrain + inland-water evaluation — callers holding `groundH` use `baseFoundationHeightAt`).
  - `applyBrush(r=4)`: `0.301 ms` (down from `1.779 ms`; well under provisional `2 ms` budget).
  - `fillPaddedChunk(18^3)`: `0.733 ms` warm / `1.166 ms` cold-apron (down from `4.399 ms`, which hit `22.665 ms >= 15 ms` on shared CI `run 48114897393`; now under the raw `1.5 ms` budget on both warm and cold-apron paths).
  - Memory footprint: `0 B` (`0` chunks) when untouched or pruned; `4,096 B` SDF-only or `8,192 B` with material overrides per edited `16³` chunk (`4,120 B` / `8,216 B` packed wire bytes).

## Copilot alignments folded in ahead of review

Matches all 4 review-thread updates queued on spec `PR #498`:
1. Positive-solid SDF convention (`outward normal = -grad`) documented explicitly for adapter negation if a mesher expects negative-solid input.
2. Submerged beds mapped from `materialAt === water` to `sand` via `solidSurfaceMaterial`, keeping water occupancy separate.
3. Continuous `w = trilinear(editedMask)` blending between analytic `heightAt - h` and stored narrow-band SDF prevents cliff jumps on unedited steep slopes inside or adjacent to edited chunks.
4. Tested `{ spanVoxels: 16, lod: 1 }` (`18³` padded, `2 m` stride) alongside `{ spanVoxels: 32, lod: 0 }` (`34³` padded, `1 m` stride) for identical `32 m` LOD footprint.

## Left unfinished / follow-ups

- Merge green `origin/main` once `main-red #501` and spec `PR #498` land, link the new tracking issue (`Closes #<issue>`), run full `@arcward/worldgen` checks, and flip ready for review.
- Optimize `fillPaddedChunk` column `heightAt` sampling (e.g. tiling/batching `groundAndWaterAt` lookups) in a follow-up if real M2 digging frame profiles show `4.4 ms` stalling mesh rebuild workers.
