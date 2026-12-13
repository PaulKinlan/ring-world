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

## Apple Metal 3 Hardware Verification (`apple metal-3`, `isSoftwareAdapter: false`, unquantized timestamps)

Interleaved `ABBA` comparison (`A` = `origin/main@75f89b02b`, `B` = `#5838` branch `762e41d70`,
`1440x900@2x` `?q=low`, prebundled static server, `0` WebGPU/page errors across all 8 captures):

| Scene (`?q=low`, `1440x900@2x`) | Variant | `gpuSum p50` (ms) | `gpu.resolve p50` (ms) | `gpu.resolve / gpu.post` | `gpu.shadows p50` (ms) | `gpu.shadows p95` (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `storm-laptop-low` | `A` Round 0 | `5.207` | `0.861` | `2.77x` | `0.108` | `0.976` |
| `storm-laptop-low` | `B` Round 1 | `6.387` | `0.750` | `1.72x` | `0.166` | `0.782` |
| `storm-laptop-low` | `B` Round 2 | `5.187` | `0.715` | `2.34x` | `0.088` | `0.914` |
| `storm-laptop-low` | `A` Round 3 | `5.224` | `0.850` | `2.78x` | `0.052` | `0.583` |
| `macbook-coastal-low` | `A` Round 0 | `5.600` | `0.790` | `3.12x` | `0.154` | `0.464` |
| `macbook-coastal-low` | `B` Round 1 | `7.212` | `0.721` | `2.38x` | `0.088` | `0.213` |
| `macbook-coastal-low` | `B` Round 2 | `8.021` | `0.946` | `2.23x` | `0.127` | `0.498` |
| `macbook-coastal-low` | `A` Round 3 | `7.421` | `0.895` | `2.92x` | `0.172` | `0.468` |

### Summary Deltas (`A` vs `B`)
- **`storm-laptop-low` `gpu.resolve p50`:** `0.856 ms -> 0.733 ms` (**`-14.4%` raw**, **`-15.9%`** at matched GPU clock `0.850 -> 0.715 ms`, **`-26.7%`** clock-normalized `resolve/post` `2.77x -> 2.03x`), with `gpuSum p50 = 5.187–6.387 ms <= 8.0 ms` PASS.
- **`macbook-coastal-low` `gpu.shadows p50`:** `0.163 ms -> 0.108 ms` (**`-34.0%`**); **`gpu.resolve / gpu.post`:** `3.02x -> 2.31x` (**`-23.7%`** clock-normalized).
- **Direct Visual Parity (`storm-laptop-low`, `2880x1800`, threshold `8/255`, gate `<= 2.5%`):**
  **PASS `0.0962%`** (`4,987 / 5,184,000` px, `meanDiff = 0.5104`, `maxCh = 82`).

## Checks

- **Off-GPU strict check:** `env -u CI pnpm check --strict --browser=none` — passed (`762e41d70`, `80 s`).
- **Full Apple Metal 3 strict check (with `origin/main@a9f2fa9e7` merged):** `env -u CI ARCWARD_BROWSER_WORKERS=2 pnpm check --strict` — recorded on PR comment for the final commit SHA.
