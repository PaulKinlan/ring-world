# 2026-12-13 — Wave 45-C Part 1 (`#5878`): `packages/sim` Digging Coarse AABB Early-Skip, Fixed-Width `v128` SIMD SDF/AABB Kernel & Fauna Optimization

- **Issue:** Refs #5878 (Part 1: `packages/sim/src/{digging,fauna}/**`; Part 2 `packages/render` WASMs tracked in a separate disjoint PR)
- **Scope:** Strictly `packages/sim/src/digging/**`, `packages/sim/src/fauna/**`, and this log file (zero edits to `packages/render/**`, `packages/worldgen/**`, `packages/core/**`, `pnpm-lock.yaml`, or root `package.json`).

## What Changed

### 1. Algorithmic First — Digging Coarse 3D AABB Early-Skip (`packages/sim/src/digging/`)
- Added `packages/sim/src/digging/aabb.ts`:
  - `rayIntersectsEditedVolumeAabb(ctx, store, startPos, dir, segLen)`: O(1) zero-allocation 3D coarse AABB test over the bounded `<= 16 m` ray's horizontal `(cs, cu)` chunk column footprint (at most `3x3 = 9` columns, padded by `DIG_VOLUME_AABB_PAD_M = VOLUME_BAND_M + 0.5 = 2.5 m`) using `store.getColumnSpan(cs, cu)` + `store.getRecord(cs, cu, ch)` and exact 3-axis slab testing with toroidal `deltaPosS` wrap.
  - Wired into `packages/sim/src/digging/raycast.ts` (`digRaycastView`): whenever no edited chunk's padded 3D AABB intersects the ray segment, `digRaycastView` skips `raycastVolume` (and its `O(editedChunkCount)` `store.listEditedChunks()` allocation/scan) and delegates straight to `raycastGround`.
  - `columnRangeTouchesEditedVolume`: added vertical span check to `packages/sim/src/digging/recovery.ts` (`createDigWalkRecovery`), skipping `baseFoundationHeightAt` and double `sampleVolumeInto` probes when walking on untouched ground strictly outside the edited vertical range of a column.
  - `cullCandidateChunkAabbs`: broadphase candidate AABB list culler dispatching to the `v128` SIMD kernel when `count >= 4` with automatic pure-TS fallback.

### 2. Bounded Fixed-Width `v128` SIMD Digging Kernel (`packages/sim/src/digging/wasm/`)
- Added `dig-sdf-kernel.wat`, `build.ts`, `dig-sdf-kernel.wasm` (**2,768 bytes** `<= 4,096 B`), `bytes.ts`, and `index.ts`:
  - **Bounded memory & determinism:** `(memory (export "mem") 1 1)` (single static 64 KiB page, `0` `memory.grow`, `grow(1)` throws `RangeError`), `0` imports, Fixed-Width `v128` SIMD (`0xfd 0x00..0xff`) only — **zero Relaxed SIMD**.
  - Pure-TS Base64 LUT decoder (zero `atob` / `Buffer.from`), fail-closed `try/catch` instantiation returning `null` on unsupported runtimes (`workerd` / `--no-experimental-wasm-simd`).
  - **`rayAabbBatchSimd` (+ `rayAabbBatchScalar` baseline):** 4-wide `f32x4` ray-vs-AABB slab culling with branch-free axis-parallel handling, NaN rejection, and compacted `(hitIdx, tEnter, tExit)` output. Matches `rayAabbBatchTs` to **0-ULP** across general, axis-parallel, NaN, and odd-tail inputs.
  - **`sampleChunkSdfBatchSimd` (+ `sampleChunkSdfBatchScalar` baseline):** 4-wide `f32x4` trilinear dequantised SDF evaluation over a `16^3` Int8 chunk using `4x v128.load16_lane` + `i8x16.shuffle` deinterleave + `i16x8.extend_low_i8x16_s` + `i16x8.max_s(-127)` clamping. Matches `sampleChunkSdfBatchTs` to **0-ULP** across interior, boundary, `-128` sentinel, and NaN/Infinity inputs.

### 3. Fauna Algorithmic & Marshaling Improvements (`packages/sim/src/fauna/`)
- `packages/sim/src/fauna/state.ts` (`queryNearbyFauna`): replaced the `O(herds.count * creatures.count)` nested creature scan (`72 * 192 = 13,824` worst-case iterations) with a single `O(creatures.count)` pre-pass into static typed scratch arrays (`Uint16Array` / `Float64Array` / `Int16Array`, zero heap allocations, identical output).
- `packages/sim/src/fauna/wasm/index.ts` (`stepFull`): added zero-allocation cached input subarray views (`ensureInputViews`, `ensureHerdInputViews`) so partial active counts (`n < 192`, `hCount < 72`) copy only the active prefix rather than all 192 creature / 72 herd slots every tick.
- Investigated upgrading `fauna-kernel.wat` (`4,093 B`, 2-wide `f64x2` SIMD, `0-ULP`) to 4-wide `f32x4` coarse screening + `f64` re-accumulation: benchmarked empirically on dense 192-creature flocks and found `0.0376 ms/tick` (`1.51x`) vs existing 2-wide `f64x2` `0.0242 ms/tick` (`2.39x`) because dense same-species hits forced double-loading `f32 -> f64`. Kept the faster 2-wide `f64x2` `fauna-kernel.wat` per evidence-first discipline.

## Measurements (Interleaved `ABBA`, Node on Apple Silicon, `@arcward/perfkit` `measureBudget`)

| Workload | Baseline (A) p50 `[p25..p75]` | Optimized (B) p50 `[p25..p75]` | Speedup | Non-Overlapping IQR | Parity |
| --- | --- | --- | --- | --- | --- |
| `rayAabbBatch(1024)` TS -> `v128` SIMD | `8.76 us` `[7.87..9.11]` | `0.58 us` `[0.56..0.61]` | **14.99x** | Yes | 0-ULP |
| `rayAabbBatch(1024)` WASM Scalar -> `v128` SIMD | `3.14 us` | `0.57 us` | **5.47x** | Yes | 0-ULP |
| `sampleChunkSdfBatch(1024)` TS -> `v128` SIMD | `10.04 us` `[9.76..10.07]` | `2.03 us` `[1.99..2.08]` | **4.94x** | Yes | 0-ULP |
| `sampleChunkSdfBatch(1024)` WASM Scalar -> `v128` SIMD | `5.04 us` | `2.01 us` | **2.51x** | Yes | 0-ULP |
| `digRaycastView` (468 edited chunks, ground-miss) `raycastVolume` -> coarse AABB skip | `44.34 us` `[42.16..48.85]` | `22.35 us` `[18.51..25.70]` | **1.98x** (just under the 2x target) | Yes (`0` `listEditedChunks` calls) | Same hit/material, `distM` within `1e-4` |
| `digRaycastView` (468 edited chunks, sky-miss) `raycastVolume` -> coarse AABB skip | `46.14 us` `[45.23..50.42]` | `21.37 us` `[20.39..22.55]` | **2.16x** | Yes (`0` `listEditedChunks` calls) | Same hit/material, `distM` within `1e-4` |

Notes on the table:
- The two `digRaycastView` rows compare against the unguarded `raycastVolume` call. On a miss, the skip path runs `raycastGround` instead of `raycastVolume`'s internal ground segment, so the parity test asserts the same `hit` and `material` and `distM` within `1e-4`, not bit-identical output.
- **Fauna: no new speedup is claimed.** `stepCreatures(192)` runs `0.0248 ms/tick` WASM vs `0.0591 ms/tick` TS (`2.38x`), but that comes from the existing, unchanged `fauna-kernel.wasm` and is context only. The partial-slice marshaling change in `fauna/wasm/index.ts` and the `queryNearbyFauna` pre-pass were checked for 0-ULP/identical output but not benchmarked on their own.

## Verification
- `node packages/sim/src/digging/wasm/build.ts --check` — PASS (`dig-sdf-kernel.wasm`: `2,768 B <= 4,096 B`)
- `pnpm --filter @arcward/sim exec vitest run src/digging/wasm/wasm.test.ts src/digging/digging.test.ts src/digging/excavation.test.ts src/fauna/wasm/wasm.test.ts src/fauna/fauna.test.ts` — `5/5` files (`54/54` tests) PASS
- Full off-GPU `env -u CI pnpm check --strict --browser=none` recorded on PR comment.
