# 2026-12-08 — Perf #736: Apple Metal 3 WGSL optimization for `packages/render/src/ambient/*.wgsl`

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Issue:** `Refs #736` (WGSL-only slice strictly disjoint from open PR #720 which owns `ambient/*.ts`)
- **Branch:** `antigravity/perf-736-render-ambient-wgsl`

## What changed

1. **`packages/render/src/ambient/gtao.wgsl`:**
   - **`csGtao`:**
     - Rejected sky (`centerDepth <= 0`) and distant (`linZ >= fadeEnd`) texels before computing unprojection constants or loading `normalRoughTex`.
     - Hoisted affine depth-unprojection constants (`scaleX`, `biasX`, `scaleY`, `biasY`) and distance falloff constants (`radiusM2`, `startM`, `invFalloffSpan`) once per thread instead of per-tap.
     - Added early `abs(dz) < radiusM` and `dist2 < radiusM2` rejections before `inverseSqrt`, tangent-plane dot, and falloff math.
     - Replaced `cos(minH1)`, `cos(maxH2)`, `cos(n)`, and `sin(n)` with exact identities (`cosN = cosGamma`, `sinN = sinSign * sqrt(1 - cosGamma^2)`, `cosMinH1 = sinN`, `cosMaxH2 = -sinN`), and added an unoccluded slice fast path (`sliceVis = 1.0` with zero `acos`/`cos` calls when neither horizon rises above the tangent floor).
   - **`csTemporalBilateral`:**
     - Stored pre-unpacked `vec2<f32>` in `tileAoZ` workgroup memory so `unpack2x16float` executes once per cooperatively loaded texel (`100` vs `576` per 8×8 workgroup, `-83%`).
     - Replaced `exp(-dz * dz)` with native `exp2(-dz * dz * INV_LN2)`.
2. **`packages/render/src/ambient/horizon.wgsl`:**
   - Replaced per-texel `8 × (cos, sin)` calls with a precomputed `const HORIZON_DIRS` lookup table and eliminated per-step division (`dh / (r * texel)` -> `dh * invDist` with `invDist *= 0.5`).
3. **`packages/render/src/ambient/ambient-at.wgsl`:**
   - Factored bilinear weights (`fx`, `ifx`, `fy`, `ify`) and replaced `exp(-d * d)` with `exp2(-d * d * 1.44269504)` in `upsampleAmbientPacked` and `upsampleAmbientR8`.

## Real Apple Metal 3 GPU measurements

Measured with `node tools/bench/gpu-checks/render-ambient.ts --headless --no-shots --seconds=2` on macOS arm64, Chromium `159.0.8154.6`, adapter `apple · metal-3`, `0` errors:

| Run | Metric | Before p50 / p95 ms | After p50 / p95 ms | Delta |
| --- | --- | ---: | ---: | ---: |
| `hero-1440p-orbit` (2560×1440, half-res 1280×720) | Compute (`gtao.wgsl`) | `1.252 / 1.371` | `1.215 / 1.251` | **-3.0% p50 / -8.8% p95** |
| `hero-1440p-compute-only` (1280×720) | Compute (`gtao.wgsl`) | `1.309 / 1.380` | `1.238 / 1.336` | **-5.4% p50 / -3.2% p95** |
| `hero-1440p-orbit` | `r8unorm` blit (`pass.ts`, owned by PR #720) | `1.727 / 1.847` | `1.688 / 1.732` | TBDR blit floor (follow-up after #720) |

Note: `render-ambient` is now predominantly bound by the separate `r8unorm` render-pass blit (`1.69 ms` in `ambient/pass.ts`, owned by open PR #720) and half-res depth memory bandwidth at low idle GPU clock; eliminating the separate `r8unorm` render-pass transition can be tackled once PR #720 lands.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`311` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/`: **3/3** files, **11/11** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts`: **1/1** file, **6/6** WebGPU tests PASS (`516 ms`; GPU vs CPU horizon `< 1e-3`, flat-plane AO `>= 0.97`, trunk crease `footAo=0.796`, `openAo=1.000`, `behindEdgeAo=1.000`)
