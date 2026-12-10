# 2026-12-10 — Zero-barrier WebGPU `subgroups` resolve -> bloom seed + odd-Retina `fusedQuarter` (Refs #4722, #4798)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4722-resolve-subgroups-bloom-seed`
**Refs:** `#4722` (MacBook Retina GPU budgets), `#4798` (Chrome WebGPU capabilities), board `#11881` / `#11894` / `#11983` / `#11995` / `#11999` / `#12006`

## Why

- Earlier `#4746` diagnostics on Apple Metal 3 proved that eliminating the `41.5 MB` (`2880x1800` `rgba16float`) bloom readback saves `-0.138 ms` in `gpu.post` (`-32%`), and writing a bloom seed inside `csResolve` with `0 B` threadgroup memory and `0` barriers costs only `+0.016 ms` (`-0.118 ms` net), whereas `var<workgroup>` + `workgroupBarrier()` added `+0.096–0.119 ms` p50 and `+0.41 ms` p95.
- Live hardware probing on Chrome `159.0.8154.6` (`apple · metal-3`) confirmed native `"subgroups"` support with fixed `subgroupMinSize === 32` and `subgroupMaxSize === 32` (`enable subgroups;` + `subgroupShuffleXor` compiles cleanly).
- Separately, `#11983` caught that `BloomPyramid.ensure()` (`post/bloom.ts:417-423`) required `sz0.width === sz1.width * 2`, silently disabling `csDownFused` on odd Retina `2429x1518` (`607x379 -> 303x189`) and wasting a `1.84 MB` `down0` texture + compute barrier + extra dispatch on non-seeded frames.

## What changed

Strictly scoped inside `packages/render/src/{device,frame,resolve,post}/` plus this log (`0` edits to `packages/core`, `apps/web`, `frame/renderer.ts`, or lockfiles):

1. **`device/device.ts` (+ `device.test.ts`):** Optionally requests WebGPU `'subgroups'` when supported with progressive fallback (drops `'subgroups'` first without losing `'shader-f16'`), records `subgroupMinSize`/`subgroupMaxSize` in telemetry `info`, and exposes `deviceSubgroupInfo(device)` / `registerDeviceSubgroupInfo(device, min, max)`.
2. **`frame/bloom-seed.ts` (+ `bloom-seed.test.ts`):** Per-device `WeakMap` one-shot hand-over channel for the `1/4`-res Karis bloom seed, `supportsSubgroup32BloomSeed(device)` (`subgroups` + `minSize >= 32`), `bloomSeedQuarterSize` / `bloomSeedFinalSize`, `setResolveBloomSeedEnabled()` kill switch for paired A/B testing, and exact `bloomQuarterSeedCpu` mirror.
3. **`resolve/resolve-compute.wgsl` + `resolve/resolve-seed.wgsl`:**
   - Factored `fn resolveAt(outCoord) -> vec4<f32>` out of `csResolve`; default `csResolve` (`16x4`) stays subgroup-, barrier-, and shared-memory-free.
   - New `csResolveSeed` (`@workgroup_size(32, 1, 1)`, `enable subgroups;`, `0 B` `var<workgroup>`, `0` `workgroupBarrier()`s): derives `(lx, ly) = (sgId & 7u, sgId >> 3u)` directly from `@builtin(subgroup_invocation_id)`, reduces 2x2 quads via `subgroupShuffleXor(..., 1u / 8u)` and 4x4 Karis cells via `vec4` `subgroupShuffleXor(..., 2u / 16u)`, and writes left/right `1/4`-res cells from lanes `0` and `4` to `@binding(8) bloomSeedOut`.
4. **`resolve/pass.ts` (+ `resolve/seed.test.ts`):** Lazily creates seed layout/pipelines/target only on SIMD32 `subgroups` devices with an active `PostPass` consumer, dispatches `ceil(outW / 8) x ceil(outH / 4)` on non-reset `>= 512 px` TAA frames, and permanently falls back to `csResolve` if async pipeline compilation ever rejects.
5. **`post/bloom.ts` + `post/pass.ts` (+ `post/bloom.test.ts`):**
   - Enabled `csDownFused` for all 2-level quarter-res sizes including odd Retina `2429x1518` (`606x378 -> 303x189`, saving `1.84 MB` VRAM + compute barrier + second dispatch on non-seeded frames).
   - Added `BloomPyramid.prepareFromQuarterSeed(...)` reusing the exact `down1` target with zero reallocation and running a single lightweight `csDown` (`1/4 -> 1/8`, `~0.011 ms`) while preserving GPU indirect gating (`csGateBloom`) and clean fallback when no seed is present.

## Off-GPU verification

- `vitest run --project node --repeats 5` on `device.test.ts`, `bloom-seed.test.ts`, `resolve/seed.test.ts`, `post/bloom.test.ts`: `4/4` files / `23/23` tests × 5 PASS in `3.91 s` (`0` flakes).
- `pnpm check --browser=none`: PASS in `49 s`:
  - `19/19` repo checks PASS (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`).
  - `@arcward/render`: `lint` (`1,139` files), `typecheck`, `test:node` (`296/296` files / `2,097/2,097` tests PASS).
  - `@arcward/web`: `lint`, `typecheck`, `build`, `test:node` (`278/278` files / `1,565/1,565` tests PASS).

## Real Apple Metal 3 GPU verification (pending `[gpu-lock]`)

- Real Metal 3 `resolve/{pass,rebase}.browser.test.ts`, `post/pass.browser.test.ts`, `frame/hifi.browser.test.ts` (verifying `usingSubgroups === true`, `seededFrames > 0`, `bloomSeedFrames > 0`, `0` WebGPU validation errors).
- Balanced 8-run Thue-Morse `ABBAABBA` (`setResolveBloomSeedEnabled(false)` vs `true`, `--headless --duration 4`) on `macbook-great-bare-high` and `macbook-coastal-high` (verifying real net win on `gpu.resolve + gpu.post` and `gpu.frame` with zero `p95` regression!).
- `7/7` real hardware visual parity (`pnpm bench --visual --hardware`).
- Full `pnpm check`.
