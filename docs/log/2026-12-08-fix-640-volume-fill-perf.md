# 2026-12-08 — Fix `fillPaddedChunk` apron recomputation & chunk-lookup overhead (#640)

Tool/model: Antigravity (Gemini 4 Neon) (`testkit-fix` swarm worker)
Issue: #640
Branch: `antigravity/fix-640-volume-fill-perf`

## Root cause

In `packages/worldgen/src/volume/field.ts`, `fillPaddedChunk(ctx, store, key, out, opts)` showed warm median `0.938 ms` vs cold `0.987 ms` locally on Apple Silicon (spiking to `16.63 ms` on 4-vCPU CI runners under `--concurrency=3`, tripping the `15 ms` 10× cap in `packages/worldgen/src/volume/volume.test.ts:666`):

1. **Un-cached ghost apron columns:** `fillPaddedChunk` called `peekColumnSlice` for the 1-voxel ghost apron ring (`68` columns for an `18³` block) without caching the resulting immutable base terrain data. On every single "warm" call where neighboring chunks were unedited, it re-ran `gatherRegion(...)`, `evalBaseHeightNormalised` + `carveInSet`, `baseFoundationHeightAt`, and 4-neighbor `evalApronHeight` + `classifyMaterial` across every uncached apron column.
2. **Repeated per-row `store.getRecord` string-key lookups:** Inside the 3D `(lh, lu, ls)` loop, `store.getRecord(cs, cu, ch)` ran per `cs` transition on every `(lh, lu)` row (~`972` string template allocations and `Map` lookups for an `18³` block), even though at most `3 × 3 × 3 = 27` unique storage chunks intersect an `18³` block.
3. **Missing finiteness validation on `key`:** `fillPaddedChunk` truncated `key.cs`/`key.cu`/`key.ch` without checking `Number.isFinite`, unlike `packChunk`.

## Changes

- `packages/worldgen/src/volume/field.ts`:
  - Added a bounded per-`RingContext` `WeakMap` LRU cache (`MAX_PADDED_COLUMN_CACHE = 32`, for `size <= 36`, covering both `18³` and `34³` blocks) of immutable base terrain column footprints (`ground`, `waterSurface`, lazily filled `found`/`foundReady` and `mat`/`matReady`), allocated strictly on `fillPaddedChunk` calls so untouched worlds allocate zero bytes.
  - Pre-resolved `(uRun, sRun)` chunk record runs once per `ch` slab into reusable scratch (`scratchSlabRecs`), cutting `store.getRecord` calls and string allocations by ~97% (`27` vs `972` for `18³`).
  - Validated `Number.isFinite` on `key.cs`, `key.cu`, and `key.ch` (throwing `RangeError`).
- `packages/worldgen/src/volume/volume.test.ts`:
  - Added regression test verifying bit-for-bit parity between warm cached `fillPaddedChunk` calls across vertical `ch` stacks (`foundReady`/`matReady` lazy population), immediate visibility of subsequent `VolumeStore` mutations, and `RangeError` on non-finite chunk coordinates.

## Measurements & verification

- Before (`origin/main`): `fillPaddedChunk(18^3) = 0.938 ms warm / 0.987 ms cold-apron` (budget `1.5 ms`, 10× CI cap `15 ms`).
- After: `fillPaddedChunk(18^3) = 0.207 ms warm / 0.665 ms cold-apron` (~4.5× faster warm, ~33% faster cold; ~7.2× below real `1.5 ms` budget and ~72× below `15 ms` CI cap).
- Checks run on final commit:
  - `node tools/check/src/cli.ts`: PASS
  - `pnpm --filter @arcward/worldgen run typecheck && lint`: PASS
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/volume.test.ts`: 12/12 PASS
  - `TURBO_SCM_BASE=origin/main pnpm check`: PASS
