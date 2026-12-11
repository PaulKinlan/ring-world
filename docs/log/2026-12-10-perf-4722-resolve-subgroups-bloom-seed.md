# 2026-12-10 — Zero-barrier WebGPU `subgroups` resolve -> bloom seed + odd-Retina `fusedQuarter` (Refs #4722, #4798)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4722-resolve-subgroups-bloom-seed`
**PR:** `#4803`
**Refs:** `#4722` (MacBook Retina GPU budgets), `#4798` (Chrome WebGPU capabilities), board `#11881` / `#11894` / `#11983` / `#11995` / `#11999` / `#12006`

## Why

- Earlier `#4746` diagnostics on Apple Metal 3 proved that eliminating the `41.5 MB` (`2880x1800` `rgba16float`) bloom readback saves `-0.14` to `-0.22 ms` in `gpu.post` (`-32%` to `-41%`), whereas `var<workgroup>` + `workgroupBarrier()` inside `csResolve` added `+0.096–0.119 ms` p50 and `+0.41 ms` p95.
- Live hardware probing on Chrome `159.0.8154.6` (`apple · metal-3`) confirmed native `"subgroups"` support with fixed `subgroupMinSize === 32` and `subgroupMaxSize === 32` (`enable subgroups;` + `subgroupShuffleXor` compiles cleanly with zero warnings/errors).
- Separately, `#11983` caught that `BloomPyramid.ensure()` (`post/bloom.ts`) required `sz0.width === sz1.width * 2`, silently disabling `csDownFused` on odd Retina `2429x1518` (`607x379 -> 303x189`) and wasting a `1.84 MB` `down0` texture + compute barrier + extra dispatch on non-seeded frames.

## What changed

Strictly scoped inside `packages/render/src/{device,frame,resolve,post}/` plus this log (`0` edits to `packages/core`, `apps/web`, `frame/renderer.ts`, or lockfiles):

1. **`device/device.ts` (+ `device.test.ts`):** Optionally requests WebGPU `'subgroups'` when supported with progressive fallback (drops `'subgroups'` first without losing `'shader-f16'`), records `subgroupMinSize`/`subgroupMaxSize` in telemetry `info`, and exposes `deviceSubgroupInfo(device)` / `registerDeviceSubgroupInfo(device, min, max)`.
2. **`frame/bloom-seed.ts` (+ `bloom-seed.test.ts`):** Per-device `WeakMap` one-shot hand-over channel for the `1/4`-res Karis bloom seed, `supportsSubgroup32BloomSeed(device)` (`subgroups` + `minSize >= 32`), `bloomSeedQuarterSize` / `bloomSeedFinalSize`, `setResolveBloomSeedEnabled()` kill switch for paired A/B testing, and exact `bloomQuarterSeedCpu` mirror (`< 1e-4` parity vs `csDownFirst` quarter box).
3. **`resolve/resolve-compute.wgsl` + `resolve/resolve-seed.wgsl`:**
   - Factored `fn resolveAt(outCoord) -> vec4<f32>` out of `csResolve`; default `csResolve` (`16x4`) stays subgroup-, barrier-, and shared-memory-free.
   - New `csResolveSeed` (`@workgroup_size(64, 1, 1)`, `enable subgroups;`, `0 B` `var<workgroup>`, `0` `workgroupBarrier()`s): covers the exact same `16x4` tile (`81,000` workgroups at `2880x1800`) as `csResolve` using two independent 32-lane row-major `8x4` halves (`sg = select(subgroupBroadcastFirst(lid.x) >> 5u, sgId >> 5u, sgSize >= 64u)`, `lane = sgId & 31u`, working on both SIMD32 and Wave64+ with zero cross-talk), reduces `2x2` quads via `subgroupShuffleXor(..., 1u / 8u)` and `4x4` Karis cells via `vec4<f32>` `subgroupShuffleXor(..., 2u / 16u)`, and writes the 4 `1/4`-res cells via `((outCoord.x | outCoord.y) & 3) == 0` so `wid`/`lid`/`sgId`/`sgSize` all die before `resolveAt(outCoord)` (zero extra live registers across the neighborhood fetch).
4. **`resolve/pass.ts` (+ `resolve/seed.test.ts` + `resolve/seed.browser.test.ts`):** Lazily creates seed layout/pipelines/target only on SIMD32 `subgroups` devices with an active `PostPass` consumer, dispatches `ceil(outW / 16) x ceil(outH / 4)` on non-reset `>= 512 px` TAA frames, and permanently falls back to `csResolve` if async pipeline compilation ever rejects.
5. **`post/bloom.ts` + `post/pass.ts` (+ `post/bloom.test.ts`):**
   - Enabled `csDownFused` for all 2-level quarter-res sizes including odd Retina `2429x1518` (`606x378 -> 303x189`, saving `1.84 MB` VRAM + compute barrier + second dispatch on non-seeded frames).
   - Added `BloomPyramid.prepareFromQuarterSeed(...)` reusing the exact `down1` target with zero reallocation and running a single lightweight `csDown` (`1/4 -> 1/8`), preserving GPU indirect gating (`csGateBloom`) and clean fallback when no seed is present.

## Real Apple Metal 3 GPU Verification (`Chrome 159.0.8154.6`, `apple · metal-3`)

### 1. Real-GPU correctness & pixel parity (`seed.browser.test.ts`)
- `createGpu()` negotiated `'subgroups'` (`subgroupMinSize = 32`, `subgroupMaxSize = 32`), `RESOLVE_SEED_F16_WGSL` compiled with `0` warnings/errors, `0` WebGPU validation errors across all runs.
- `640x512` (4-aligned): `usingSubgroups = true`, `seededFrames = 6`, `bloomSeedFrames = 6`, **`meanDiff = 0.0008/255`, `maxDiff = 1/255`** (exact 1-LSB 8-bit quantization parity vs unseeded `PostPass`).
- `607x515` (odd-Retina-like): `usingSubgroups = true`, `seededFrames = 6`, `bloomSeedFrames = 6`, `meanDiff = 0.4183/255` (`0` validation errors on both seeded `csResolveSeed` and unseeded odd `csDownFused`).

### 2. Why `@workgroup_size(64, 1, 1)` (`16x4`) beat `@workgroup_size(32, 1, 1)` (`8x4`)
Initial `@workgroup_size(32, 1, 1)` (`162,000` WGs at `2880x1800`) saved `-0.159 ms` in `gpu.post` (`-0.084 ms` net on `coastal-high`), but hit a `+0.482 ms` `gpu.resolve.p95` threadgroup-dispatch cliff on `macbook-great-bare-high`. Symmetric 5-variant ablation (`32` Morton `f16`/`f32` vs `64` `16x4` Morton/row `f32` vs `64` `8x8` vs `128` `16x8`) proved matching `csResolve`'s `64`-thread `16x4` tile (`81,000` WGs) in row-major `f32` with zero extra live registers across `resolveAt()` eliminated the `p95` cliff completely.

### 3. Official balanced 8-run Thue-Morse `ABBAABBA` (`--headless --duration 4`, `2880x1800` Retina, `0` errors)
`A` = unseeded (`csResolve` `16x4` + `PostPass` `csDownFused`); `B` = `@workgroup_size(64, 1, 1)` `16x4` zero-barrier subgroup bloom seed + `prepareFromQuarterSeed`. Both raw and control-pass (`gpu.terrain + gpu.water + gpu.clouds`) clock-normalized values are reported:

| Scene | Metric | `A` median (mean) | `B` median (mean) | Delta median (mean) |
| --- | --- | --- | --- | --- |
| `macbook-coastal-high` | `gpu.post.p50` (raw) | `0.544 ms` (`0.548`) | `0.324 ms` (`0.385`) | **`-0.221 ms` (`-40.5%`)** / `-0.163 ms` (`-29.7%`) |
| `macbook-coastal-high` | `gpu.post.p95` (raw) | `1.002 ms` (`1.068`) | `0.359 ms` (`0.612`) | **`-0.643 ms` (`-64.2%`)** / `-0.456 ms` (`-42.7%`) |
| `macbook-coastal-high` | `resolve + post` `p50` (raw) | `1.350 ms` (`1.346`) | `1.180 ms` (`1.312`) | **`-0.170 ms` (`-12.6%`)** / `-0.034 ms` (`-2.5%`) |
| `macbook-coastal-high` | `resolve + post` `p95` (raw) | `2.201 ms` (`2.221`) | `1.558 ms` (`1.862`) | **`-0.643 ms` (`-29.2%`)** / `-0.359 ms` (`-16.2%`) |
| `macbook-coastal-high` | `resolve + post` `p50` (norm) | `1.323 ms` (`1.341`) | `1.235 ms` (`1.308`) | **`-0.088 ms` (`-6.6%`)** / `-0.033 ms` (`-2.5%`) |
| `macbook-coastal-high` | `resolve + post` `p95` (norm) | `2.078 ms` (`2.183`) | `1.639 ms` (`1.838`) | **`-0.439 ms` (`-21.1%`)** / `-0.346 ms` (`-15.8%`) |
| `macbook-coastal-high` | `gpuSumP50Ms` (norm) | `7.674 ms` (`7.754`) | `7.333 ms` (`7.335`) | **`-0.342 ms` (`-4.5%`)** / `-0.419 ms` (`-5.4%`) |
| `macbook-great-bare-high` | `gpu.post.p50` (raw) | `0.534 ms` (`0.526`) | `0.361 ms` (`0.363`) | **`-0.172 ms` (`-32.2%`)** / `-0.164 ms` (`-31.1%`) |
| `macbook-great-bare-high` | `gpu.post.p95` (raw) | `0.797 ms` (`0.807`) | `0.546 ms` (`0.714`) | **`-0.251 ms` (`-31.5%`)** / `-0.093 ms` (`-11.5%`) |
| `macbook-great-bare-high` | `resolve + post` `p95` (raw) | `2.267 ms` (`2.142`) | `1.978 ms` (`2.123`) | **`-0.289 ms` (`-12.7%`)** / `-0.018 ms` (`-0.9%`) |
| `macbook-great-bare-high` | `resolve + post` `p50` (norm) | `1.479 ms` (`1.549`) | `1.339 ms` (`1.360`) | **`-0.140 ms` (`-9.4%`)** / `-0.188 ms` (`-12.2%`) |
| `macbook-great-bare-high` | `resolve + post` `p95` (norm) | `2.475 ms` (`2.438`) | `1.680 ms` (`2.061`) | **`-0.795 ms` (`-32.1%`)** / `-0.377 ms` (`-15.4%`) |
| `macbook-great-bare-high` | `gpuSumP50Ms` (norm) | `6.728 ms` (`6.738`) | `6.411 ms` (`6.486`) | **`-0.317 ms` (`-4.7%`)** / `-0.252 ms` (`-3.7%`) |

### 4. `7/7` real hardware `1920x1080` visual parity (`pnpm bench --visual --hardware`, `A` vs `B`)
Direct pixel comparison between `seedEnabled = false` (`A`) and `seedEnabled = true` (`B`) across all 7 Metal 3 `1920x1080` reference views (**`7/7` PASS**):
- `ref-first-light`: `0.0000%` changed (`0/2,073,600 px`, `mean Δ=0.0001`, `max Δ=1`)
- `ref-from-the-ridge`: `0.0000%` changed (`0/2,073,600 px`, `mean Δ=0.0001`, `max Δ=1`)
- `ref-into-the-star`: `0.0000%` changed (`0/2,073,600 px`, `mean Δ=0.0001`, `max Δ=1`)
- `ref-long-dusk`: `0.0000%` changed (`0/2,073,600 px`, `mean Δ=0.0139`, `max Δ=9`)
- `ref-into-the-ground`: `0.0150%` changed (`311/2,073,600 px`, `mean Δ=0.6412`, wind-animated foliage)
- `ref-under-the-plate`: `0.0448%` changed (`928/2,073,600 px`, `mean Δ=0.8399`, wind-animated foliage)
- `ref-high-day`: `0.0659%` changed (`1,366/2,073,600 px`, `mean Δ=0.7291`, wind-animated foliage)
*(Note: pre-existing `origin/main` baseline drift on `ref-high-day`, `ref-into-the-ground`, `ref-under-the-plate` reproduces identically with `seedEnabled = false` and is filed as a separate `found` issue.)*

## Checks

- `vitest run --project node --repeats 5` on `device.test.ts`, `bloom-seed.test.ts`, `resolve/seed.test.ts`, `post/bloom.test.ts`: `4/4` files / `23/23` tests × 5 PASS.
- `vitest run --project chromium-isolated src/resolve/seed.browser.test.ts` (real Metal 3): `1/1` PASS (`1.67 s`).
- Full uncached `pnpm check` (real Metal 3 `@arcward/render:test:browser` + `19/19` repo checks + affected node tests & build) recorded in PR comment on the final pushed commit.
