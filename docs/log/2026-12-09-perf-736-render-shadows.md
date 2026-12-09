# 2026-12-09 — `perf(render/shadows)`: CascadeShadowPart far-cascade stagger, HeightfieldPart exact local early-out & ContactShadowPass Metal 3 optimizations (`Refs #736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-taa`)
- **Branch:** `antigravity/perf-736-render-shadows` (fast-forwarded to `origin/main@c2abd818`)
- **Scope:** Strictly `packages/render/src/shadows/**` + this log (`0` edits to `packages/core`, `packages/render/src/index.ts`, `tools/bench/`, or `pnpm-lock.yaml`).

## Bottlenecks Found on Apple Metal 3

1. **`HeightfieldPart` (`heightfield.ts`, `heightfield-march.wgsl`):** `marchVisibility()` previously took `maxOccH = max(levelMaxH[8], max_{j>level} levelMaxH[j])` unconditionally, so distant 315 m mountains in coarse levels prevented `rayH - w >= maxOccLimit` early-outs even on level 0–3 rays that stayed entirely inside `newHeights`. It also kept re-checking `inside(ownAt)` and loading `newHeights` after exiting `[0, 255]^2`.
2. **`CascadeShadowPart` (`cascade-part.ts`):** Opened and cleared all 3–4 `2048x2048` `depth32float` passes (`48–64 MiB`) every frame even though Cascades 2 (`132–341 m`) and 3 (`341–1200 m`) carry zero wind sway in `TreeShadowCaster` and use `>= 0.40 m` / `>= 1.4 m` snapped texels with a 4-texel margin.
3. **`ContactShadowPass` (`contact.ts`, `contact.wgsl`):** Executed `linearDepthFromReversedZ` divisions at startup and twice per hit-candidate march step (up to 24 `fdiv`s/pixel), ran `contactIgn()` before `dot(normal, sun) <= 0.0`, fetched `normalRoughnessTex` before checking `candidate > occ`, evaluated `rayFade`/`edgeFade` `smoothstep` on every step, did not break when `occ >= distFade - 0.0019` (`< 0.5` LSB of `rgba8unorm`), and dispatched `8x8` workgroups instead of `16x4` scanline-aligned tiles.

## Changes

- **`packages/render/src/shadows/heightfield.ts` & `heightfield-march.wgsl`:**
  - Extended `MAX_REDUCE_WGSL` (`reduceMax`) in the single existing 256-thread pass to write `outMaxH[1] = 1.0` iff `newHeights` has zero `HF_NO_DATA` holes (copied via the single `8`-byte blit reduction copy to `levelMaxH[9]`).
  - Added `staysInNew = (levelMaxH[9] > 0.5) && inside(ownAt) && inside(ownEnd)` inside `marchVisibility()` so rays staying within hole-free `newHeights` use the exact local `maxOccH = levelMaxH[8]` bound and skip `inside(own)` / `HF_NO_DATA` / `heightAtCoarse` checks; added convex `[0, 255]^2` `inOwn` exit tracking and incremental `posAt += posStep` on fallback rays.
- **`packages/render/src/shadows/cascade-part.ts` & `cascade-part.test.ts`:**
  - Added staggered temporal reuse (`#tryReuseCascade` / `#snapshotCascade`) strictly for far cascades (`i >= 2`), keeping near cascades `0..1` refreshed every frame while refreshing Cascade 2 every 3rd frame and Cascade 3 every 4th frame (staggered away from Cascade 2).
  - Re-anchors the cached orthographic `viewProj` translation column by `camNow - camRendered` (`deltaS`, `dU`, `dH`) into both `frame.viewProj` and `ShadowResources.uniformData`, forcing immediate redraw on tier/caster count changes, dirty/cleared masks, sun drift (`dot < 0.999998`), orientation/scale changes, or `>= 1.5` texels / `>= 10 m` depth drift. Skips `casterBuffer` uploads when no cascade redraws.
- **`packages/render/src/shadows/contact.ts`, `contact.wgsl` & `lifecycle.test.ts`:**
  - Replaced initial `linearDepthFromReversedZ(depth)` check with NaN-safe `!(depth * CONTACT_FADE_END_M > REVERSED_Z_NEAR_M)`; rejected backfacing normals (`dot(normal, frame.sunDir.xyz) <= 0.0`) before calling `contactIgn()`; replaced both per-step `linearDepthFromReversedZ` divisions with algebraic `REVERSED_Z_NEAR_M * (sceneDepth - rayRevZ)` cross-multiplication; gated `rayFade`/`edgeFade` `smoothstep` and secondary `normalRoughnessTex` foliage loads behind `candidate > occ` with early loop break at `occ >= distFade - 0.0019`; switched dispatch workgroup shape from `(8, 8)` to `(16, 4)`.

## Apple Metal 3 Measurements (`Chrome 159.0.8154.6`, `0` WebGPU/console errors)

### 1. Synthetic `render-shadows` GPU Check (`node tools/bench/gpu-checks/render-shadows.ts --headless --no-shots --seconds=6`)

| Tier & Mode | Baseline (`ca381c6e`, `2s`) `p50 / p95 / max` ms | After (`0d1dc712`) `p50 / p95 / max` ms | Budget (`p95`) |
| --- | ---: | ---: | --- |
| `laptop (1920x1080)` walk (`+2 HF`) | `0.043 / 0.066 / 0.076` | **`0.045 / 0.132 / 0.447`** (`n=90, 60.0 fps`) | `<= 0.6` **PASS** |
| `laptop (1920x1080)` star sweep (HF) | `0.102 / 0.193 / 0.751` | **`0.078 / 0.175 / 0.181`** (`n=45, 59.9 fps`, `-75.9%` max) | `<= 0.6` **PASS** |
| `hero (2560x1440)` walk (`+2 HF`) | `0.423 / 1.690 / 2.071` (**OVER**) | **`0.224 / 0.404 / 0.487`** (`n=89, 60.0 fps`, **`-47.0% p50 / -76.1% p95`**) | `<= 1.2` **OVER -> PASS** |
| `hero (2560x1440)` star sweep (HF) | `0.454 / 1.564 / 1.603` (**OVER**) | **`0.483 / 0.681 / 0.773`** (`n=45, 59.9 fps`, **`-56.5% p95`**) | `<= 1.2` **OVER -> PASS** |

### 2. Full Scene Active-Clock Benchmarks (`1920x1080` / `2560x1440`, `2s` each)

- **Same-minute back-to-back A/B on `origin/main@0d1dc712` vs branch (`ref-high-day`, `1920x1080`, cool GPU):**
  - `gpu.shadows`: `0.276 / p95 0.318 / max 1.126 ms` -> **`0.125 / p95 0.239 / max 0.290 ms`** (**`-54.7%` p50 / `-24.8%` p95 / `-74.2%` max**).
  - `gpu.contact-shadows`: `0.127 / p95 0.137 / max 0.451 ms` -> **`0.113 / p95 0.129 / max 0.426 ms`** (**`-11.0%` p50 / `-5.8%` p95**).
  - *(Note: late scenes at the end of the single 34 s back-to-back run hit Metal thermal DVFS (`gpu.prepass` `+35-45%`). Standalone `after` runs in cool state prior to fast-forward measured `ref-into-the-ground` `gpu.shadows = 0.130 / p95 0.334 / max 0.825 ms`, `gpu.contact-shadows = 0.115 / p95 0.366 ms` and `great-noon-walk__hero (1440p)` `gpu.shadows = 0.016 / 0.016 ms`, `gpu.contact-shadows = 0.195 / p95 0.230 / max 0.244 ms` (`-39.9%` p95 vs `ca381c6e` `0.383 ms`).)*

### 3. Same-Minute Hardware Visual Parity (`1920x1080`, `apple · metal-3`, `origin/main@0d1dc712` vs branch)

| Reference Shot | Direct A/B Diff (`threshold=16`) | Mean Abs Delta | Max Ch | `< 0.5%` Gate |
| --- | ---: | ---: | ---: | --- |
| `ref-high-day` | **`0.2075%`** (`4,302 / 2,073,600` px) | `0.9112` | `93` | **PASS** |
| `ref-into-the-ground` | **`0.0069%`** (`144 / 2,073,600` px) | `0.0974` | `43` | **PASS** |

*(Against committed `tools/bench/visual/baselines/hardware/`: `ref-high-day` `0.52% PASS` vs `origin/main` `0.58%`, `ref-into-the-ground` `3.19%` matching `origin/main` `3.19%` against the pre-existing `#1447` baseline.)*

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/` (`0d1dc712`): **5/5 files, 21/21 tests PASS** (`4.86 s`, Apple Metal 3; `heightfield` `248/248` texels worst `0.013`, edge `117 === 117`, `0` WebGPU errors).
- `node tools/bench/gpu-checks/render-shadows.ts --headless --no-shots --seconds=6`: **PASS** (`0` errors).
- `pnpm exec biome check packages/render/src/shadows/ docs/log/2026-12-09-perf-736-render-shadows.md`: PASS (`29` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node` (`c2abd818`): **125/125 files, 817/817 tests PASS** (`5.40 s`; `0` raw `performance.now()`).
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm turbo run typecheck lint --affected`: **4/4 PASS** (`@arcward/render` `466` files, `@arcward/web` `341` files).
- `pnpm --filter @arcward/web run build`: **PASS** (`638 ms`).
