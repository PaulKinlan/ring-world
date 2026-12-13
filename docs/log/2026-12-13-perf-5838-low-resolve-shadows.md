# 2026-12-13 — `#5838` Laptop `?q=low` `resolve` & `shadows` Optimization

## Problem

On `storm-laptop-low` (`/r/storm-span?class=small&t=0.35&q=low` at `1440x900@2x` -> `2160x1350`
settled canvas, Apple Metal 3), `gpuSum p50` reached `8.077 ms` (over the `8.0 ms` laptop budget),
with `gpu.resolve` at `1.193 ms p50 / 1.615 ms p95` (vs `0.70 ms` laptop budget) and `gpu.shadows`
at `0.920 ms p50 / 1.618 ms p95` (vs `0.60 ms` laptop budget).

## Root Causes & Changes (Strictly Inside `packages/render/src/resolve/` & `packages/render/src/shadows/`)

1. **`ResolvePass` low-tier specialization (`R_LOW_QUALITY`, `resolve.wgsl`, `resolve-compute.wgsl`, `pass.ts`):**
   - Added `override R_LOW_QUALITY: bool = false;` specialized in both `csResolve` and
     `csResolveSeed` when `qualityPreset === 'low'` (or legacy `quality === 'low'`), leaving
     `medium` / `high` / `ultra` (`R_LOW_QUALITY = 0`) bit-identical.
   - When `R_LOW_QUALITY = 1`:
     - Uses a 5-tap `'+'` cross neighborhood (`C, L, R, U, D`) instead of the 7-tap checkerboard
       (`-28.6%` `sceneColor` loads, `-28.6%` `toWorkFast()` divisions, `-6` peak live `f32` VGPRs).
     - Uses single-tap hardware bilinear history sampling (`textureSampleLevel`) when moving
       (`distPx >= 0.01`, keeping exact `textureLoad` when still), letting Metal/Tint dead-code
       eliminate the 5-tap cubic `sampleHistory()` function and its peak VGPR footprint across the
       entire compute kernel.
     - Reuses the already-computed 5-tap YCoCg neighborhood mean `m1` for `needSoft` instead of
       issuing a serial dependent `sceneColor` bilinear fetch at the end of `resolveFinish`.
2. **`CascadeShadowPart` 2-cascade laptop far-cascade reuse (`cascade-part.ts`):**
   - Previously `i < 2` disabled temporal reuse for all cascades on 2-cascade laptop tiers even
     though laptop Cascade 1 covers `0..400 m` (`~0.68 m/texel`, coarser than hero Cascade 2 at
     `~0.30 m/texel`).
   - Enabled temporal reuse (`maxAge = 2`, 1 redraw per 3 frames) for Cascade 1 when `count === 2`
     using existing `deltaCam` translation re-anchoring, plus hardened caster-list identity tracking
     so same-length caster swaps immediately invalidate cached far cascades.
3. **`HeightfieldPart` laptop march cadence (`heightfield-math.ts`, `heightfield.ts`):**
   - Added `HF_ROWS_PER_FRAME_BY_LEVEL = { laptop: 16, hero: 32 }` (preserving `HF_ROWS_PER_FRAME = 32`
     on hero), halving per-frame heightfield compute march workgroups on `?q=low` (`16x4 -> 16x2`)
     while producing identical final heightfield shadow maps.

## Verification

- **Part 1 (off-GPU):** `env -u CI pnpm check --strict --browser=none` — pending measurement.
- **Part 2 (Apple Metal 3 hardware):** Paired `ABBA` `storm-laptop-low` benchmark (`gpuSum <= 8.0 ms`),
  `<= 2.5%` visual parity, and hardware `resolve` + `shadows` browser suites — pending `[chromium-slot]`.
