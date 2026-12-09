# 2026-12-09 — Harden `@arcward/worldgen` `volume` WASM bridges, raycast, codec, foundation & column-cache guards

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/fix-worldgen-volume-runtime-guards`

## What changed

Hardened all runtime, WASM bridge, raycast, codec, foundation, and column-cache entry points in `packages/worldgen/src/volume/` while preserving 100% bit-exact WASM/TS parity:

1. **`packages/worldgen/src/volume/wasm/runtime.ts`**:
   - Tracked `lastCtxRef` alongside `lastRingKey` in `syncBaseContext()` so distinct `RingContext` objects sharing a `ringKey` never reuse stale WASM tables, and validated non-null `ctx`/`provinceStyles`/`provinceCdf`/`builderOctaves`.
   - Added `bindBaseViews()` / `bindVolumeViews()` with detached-buffer view refresh when `exports.mem.buffer` changes.
   - Validated integer positive `ns`/`nu`, finite `ts0`/`s0`/`u0`/`stride`, and non-null `out` in `fillBaseGridRectWasm()` (closing negative `ns = -2, nu = -2` where `ns * nu > 0` bypassed bounds checks and passed negative dims into WASM).
   - Validated `Number.isInteger(octaveEnd)` in `evalBaseHeightWasm()` (closing `NaN` bypass) and wrapped all 3 WASM calls (`evalBaseAt`, `fillBaseGridRect`, `evalBaseFoundationAt`) + `resetCaches()` in `try/catch` for clean TS fallback.
2. **`packages/worldgen/src/volume/raycast.ts` (`raycastVolume`)**:
   - Guarded nullish `ctx`/`spec`/`store`/`start`/`dir`, degenerate `circumferenceM`/`tilesAround0 <= 0`, and non-finite `nStart`.
   - Added overflow-safe `dhypot` direction normalization for `|dir| > 1e100` (`[0, 0, -1e200]`).
   - Guarded `(ctx.maxPossibleHeightM - start.h) / dh` overflow on tiny negative `dh`, non-finite `c0`/`cPrev`/`dPrev`/`dNext`/`slabRange`, and added `if (tNext <= t) break;` in the edited-chunk march to prevent 200k-step stalls at huge `t`.
3. **`packages/worldgen/src/volume/codec.ts` (`encodeVolumeChunk`, `decodeVolumeChunk`)**:
   - Validated `sdf instanceof Int8Array` and `material === null || material instanceof Uint8Array` (`RangeError` instead of `TypeError`).
   - Wrapped `new DataView(buf)` in `decodeVolumeChunk()` with `try/catch` to throw `RangeError` cleanly on detached `ArrayBuffer`s.
4. **`packages/worldgen/src/volume/foundation.ts` & `column-cache.ts`**:
   - Guarded nullish `ctx`/`slice` and non-finite `ts0`/`s`/`u`/`groundH`/`h` across `baseFoundationHeightAt`, `foundationHeightAt`, and `subsurfaceMaterialAt`.
   - Rejected non-safe-integer `cs`/`cu` in `getColumnSlice()` (`RangeError`) and `peekColumnSlice()` (`undefined`) so `"NaN:NaN"` keys can never pollute the LRU cache.
5. **Tests (`guards.test.ts`, `wasm.test.ts`)**:
   - Added deterministic regression tests covering every guard and ringKey-aliasing parity.

## Verification

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/worldgen typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/worldgen exec biome check src/volume/`: PASS (`16` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/guards.test.ts src/volume/wasm.test.ts src/volume/volume.test.ts`: PASS (`3/3` files, `28/28` tests, `2.40 s`; `fill34x8: 1.14 ms` [`10.22x`], `height100: 0.39 ms` [`8.28x`], `fillPaddedChunk(18^3): 0.061 ms`, bit-exact WASM/TS parity)
