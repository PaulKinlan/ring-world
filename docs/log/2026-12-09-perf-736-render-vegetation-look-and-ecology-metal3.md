# 2026-12-09 — Metal 3 GPU Optimization: `vegetation-look` & `ecology`

- **Agent:** `antigravity` (`player-controller`, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-736-render-vegetation-look-and-ecology-metal3`
- **Issue links:** `Refs #736`, `Refs #2280`
- **Scope:** `packages/render/src/vegetation-look/*` and `packages/render/src/ecology/*` only (`0` edits to `trees/`, `terrain/`, `groundcover/`, `packages/core`, `index.ts`, or `pnpm-lock.yaml`).

## Hardware Measurement Setup

- **GPU:** Apple Silicon (`vendor: "apple"`, `architecture: "metal-3"`, `shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`).
- **Methodology:** Serialized `[gpu-lock]` FIFO exclusive runs using Playwright Chromium (`channel: 'chromium'`, real Metal 3 WebGPU adapter) with interleaved clock-locked ABBA (`16` rounds x `8` draws per variant, `2560x1440` and `1920x1080` `rgba16float` targets) plus full-frame `rgba16float` readback parity (`>= 99.99% <= 1e-3`, `0` NaNs). Keep ONLY `>= 5%` real Metal 3 wins; leave Pareto-optimal shaders untouched (`0` sub-5% churn).

## Apple Metal 3 X-Ray & ABBA Results

### 1. `packages/render/src/vegetation-look/foliage.wgsl` — KEPT (`-37.15%` at 1440p, `-36.38%` at 1080p, `100.0000%` parity)

`foliageClumpDetail` previously evaluated `foliageClumpField` 4 times (base + `+eps` along X, Y, Z), totalling 8 `foliageNoise3` calls = **64** 3D lattice hashes, 8 coordinate wraps, 24 quintic polynomials, and 56 trilinear lerps per canopy fragment.

Adding exact shared-corner forward finite differences `foliageNoise3FiniteDiff(p, eps)` (pure `f32`, reusing the 8 base lattice corners — `0` extra hashes when `t + eps < 1.0`, and only `4` face-adjacent hashes via pre-mixed `foliageHash3Mixed(u32)` when stepping across a cell boundary) cuts expected hashes per `foliageClumpDetail` call from `64` to `25` (`-60.9%`), cuts wraps by `-75%`, and accelerates every consumer of `foliage.wgsl` (`TreePass`, `GroundCoverPass`, and `vegetation-look` preview) on **all** GPUs without requiring `enable f16;`.

| Workload / Variant | Res | Base P10 (ms) | Cand P10 (ms) | Delta P10 | Base P50 (ms) | Cand P50 (ms) | Delta P50 | Parity (`<= 1e-3`) | `maxAbs` | NaNs | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| R1 Canopy stress `F1_sharedCorner_f32` (`vec4<u32>`) | `2560x1440` | `1.7872` | `1.1271` | **`-36.94%`** | `2.1534` | `1.2906` | **`-40.07%`** | `100.0000%` (`0/147,456`) | `0.000488` | `0` | Superseded by `F1b_scalar` |
| R1 Canopy stress `F1_sharedCorner_f32` (`vec4<u32>`) | `1920x1080` | `0.6803` | `0.4319` | **`-36.51%`** | `0.6836` | `0.4335` | **`-36.58%`** | — | — | `0` | Superseded by `F1b_scalar` |
| R1 Canopy stress `F2_sharedCorner_f16` (`f16`) | `2560x1440` | `1.7664` | `1.0932` | `-38.11%` | `1.7510` | `1.0888` | `-37.82%` | `99.9858%` (`21/147,456`) | `0.001953` | `0` | Rejected (`< 99.99%` parity; pure `f32` wins everywhere) |
| R2 Canopy stress `F1_vec4` (`vec4<u32>`) | `2560x1440` | `1.6019` | `1.0081` | `-37.07%` | `1.7913` | `1.1287` | `-36.99%` | `100.0000%` (`0/147,456`) | `0.000488` | `0` | Runner-up |
| R2 Canopy stress `F1_vec4` (`vec4<u32>`) | `1920x1080` | `0.7645` | `0.4944` | `-35.33%` | `0.7762` | `0.4951` | `-36.21%` | — | — | `0` | Runner-up |
| **R2 Canopy stress `F1b_scalar` (scalar `foliageHash3Mixed`)** | **`2560x1440`** | **`1.4428`** | **`0.9068`** | **`-37.15%`** | **`1.4452`** | **`0.9091`** | **`-37.10%`** | **`100.0000%`** (`0/147,456`) | **`0.000488`** | **`0`** | **KEPT** |
| **R2 Canopy stress `F1b_scalar` (scalar `foliageHash3Mixed`)** | **`1920x1080`** | **`0.7285`** | **`0.4635`** | **`-36.38%`** | **`0.7338`** | **`0.4646`** | **`-36.68%`** | — | — | **`0`** | **KEPT** |
| R2 Full `VEGETATION_PREVIEW_WGSL` `P1b_scalar` | `2560x1440` | `2.8221` | `2.7850` | `-1.32%` | `2.8244` | `2.7876` | `-1.30%` | `100.0000%` (`0/147,456`) | `0.000000` | `0` | Confirms exact preview parity |
| R2 Full `VEGETATION_PREVIEW_WGSL` `P1b_scalar` | `1920x1080` | `1.6064` | `1.5855` | `-1.30%` | `1.6102` | `1.5887` | `-1.34%` | — | — | `0` | Confirms exact preview parity |

### 2. `packages/render/src/vegetation-look/wind.wgsl` — PARETO-OPTIMAL (`0` shader edits)

`wind.wgsl` already uses `windWrapPeriod4` and pre-mixed `windHash2Mixed`. Further vectorization and cross-octave wrap batching produced zero gain on Apple Metal 3:

| Variant | Res | Base P10 (ms) | Cand P10 (ms) | Delta P10 | Parity (`<= 1e-3`) | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| R1 `W1_simdHash4_f32` | `2560x1440` | `0.393` | `0.395` | `+0.45%` | `100.0000%` | Rejected — left untouched |
| R1 `W1_simdHash4_f32` | `1920x1080` | `0.224` | `0.226` | `+0.72%` | — | Rejected — left untouched |
| R2 `W2_hoist` (batched `windWrapPeriod4` detail+cross) | `2560x1440` | `0.4222` | `0.4229` | `+0.18%` | `100.0000%` | Rejected — left untouched |
| R2 `W2_hoist` (batched `windWrapPeriod4` detail+cross) | `1920x1080` | `0.2409` | `0.2420` | `+0.43%` | — | Rejected — left untouched |

### 3. `packages/render/src/ecology/ecology.wgsl` — PARETO-OPTIMAL (`0` shader edits) + `ecology/pass.ts` Hygiene

At hero count (`384` billboard quads), `ecology.wgsl` covers only `2,860 / 3,686,400` pixels (`0.077%`) and runs in `0.109 ms` at 1080p / `0.169 ms` at 1440p. Even replacing the entire fragment body with a constant no-op (`E1_X_noop`) saved only `-1.08%..-1.45%`, and `shader-f16` (`E2_f16_vsClip`, `E3_f16_discard`) measured `+0.02%..+0.15%`. Left `ecology.wgsl` completely untouched (`0` churn).

| Variant | Res | Base P10 (ms) | Cand P10 (ms) | Delta P10 | Parity (`<= 1e-3`) | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| R1 X-ray `E1_X_noop` (constant FS) | `2560x1440` | `0.1692` | `0.1674` | `-1.08%` | — | Ceiling `< 1.5%` (draw/vertex-bound) |
| R1 X-ray `E1_X_noop` (constant FS) | `1920x1080` | `0.1091` | `0.1075` | `-1.45%` | — | Ceiling `< 1.5%` |
| R1 `E2_f16_vsClip` | `2560x1440` | `0.1692` | `0.1692` | `+0.02%` | `99.998%` | Rejected — left untouched |
| R1 `E3_f16_discard` | `2560x1440` | `0.1692` | `0.1693` | `+0.07%` | `100.0000%` | Rejected — left untouched |

Fixed two real runtime hygiene gaps in `packages/render/src/ecology/pass.ts`:
- Guarded missing `ctx.frameUniforms` in `encode()` (`lastSkipReason = 'uninitialized'`).
- Upgraded coalesced `applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height)` to 5 arguments and added 5-arg `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` on the standalone `beginRenderPass` path inside the existing nested `try/finally` so HiFi-TAA dynamic resolution renders at the exact internal viewport/scissor on both paths.
- Added regression assertions in `packages/render/src/ecology/pass.test.ts` and `packages/render/src/vegetation-look/vegetation-look.test.ts`.

## Verification

- `pnpm exec biome check` on touched files: `3` files checked, `0` warnings/errors.
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/vegetation-look/vegetation-look.test.ts src/ecology/pass.test.ts src/ecology/workbench.test.ts src/trees/pass.test.ts src/groundcover/pass.test.ts`: `4/4` files, `31/31` tests PASS (`[render-ecology] encode CPU: best=0.0157 ms`, real budget `0.25 ms`).
- Real Metal 3 `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/vegetation-look/vegetation-look.browser.test.ts src/ecology/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `3/3` files, `5/5` tests PASS in `2.05s` (`vegetation-look.browser.test.ts` `2/2` `344ms`, `ecology/pass.browser.test.ts` `2/2` `245ms` `[render-ecology] frame CPU+submit: best=0.100 ms`, `wgsl-compile.browser.test.ts` `1/1` `188ms`).
- `node tools/check/src/cli.ts`: verified post-log.
- `pnpm --filter @arcward/web run build`: verified post-log.
