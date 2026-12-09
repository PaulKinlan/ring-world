# 2026-12-09: `packages/render/src/shadows` Phase 4 GPU Optimization (Apple Metal 3)

- **Tool / Model:** `antigravity` (`gemini-flash-next`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-shadows-gpu-phase4-metal3`

## What Was Measured (Single-Submit Zero-Overlap Apple Metal 3 ABBA)

Profiled all GPU passes under `packages/render/src/shadows/*` on real Apple Metal 3 (`adapter.features` has `shader-f16` + `timestamp-query`, `0` validation/uncaptured errors, `batch=2, rounds=6` clock-locked ABBA with 250 ms async specialization warmup):

### 1. Winner Shipped: `ContactShadowPass` (`packages/render/src/shadows/contact.wgsl`)

- **Bottleneck:** In `bothInBounds`, the 12-step serial `for (var i = 0; i < CONTACT_STEPS; i++)` loop serialized every `textureLoad(depthTex, coord, 0)` behind its previous iteration's `if (occ >= distFade - hf(0.0019)) break;`, stalling Metal 3 wave execution on dependent texture latency while duplicating the 30-line hit-test/foliage-weight block across `bothInBounds` and the `else` fallback.
- **Change:**
  - Extracted `contactStepCandidate(...)` (shared by both `bothInBounds` and the `else` fallback, eliminating duplication while preserving the fallback's `let clip = s0 + sd * tFrac;` / `let suv = clip.xy * invW;` path and existing `producers.test.ts` contracts).
  - Extracted `contactEvalPair(...)` and unrolled the 12-step `bothInBounds` march into 6 x 2-step pairs issuing two `textureLoad(depthTex, ..., 0)` fetches back-to-back per batch before evaluating hits and testing `occ >= stopThresh`.
- **Rejected Contact Alternatives (Metal 3 R1–R4):**
  - `V_contact_prefetch_depth_nr`: `+1.00%` (`1440p_hero`), `+0.41%` (`1440p_dense`) — rejected.
  - `V_contact_loop2` (`for (var i = 0; i < CONTACT_STEPS; i += 2)`): `-8.66%` paired (`1440p_dense`) / `-9.18%` paired (`1080p_hero`) vs `-16.15%` to `-21.79%` for compile-time step constants (`contactEvalPair`), because the runtime loop counter, back-edge branch, and `i == 0` `select()` added warp overhead — rejected.
  - `V_contact_batch3` (`-16.09%` p10 @ `1440p_dense`) & `V_contact_batch4` (`-13.47%` p10 @ `1440p_dense`): slower and higher live register footprint than 2-step batches — rejected.

- **Live `HEAD` vs `origin/main` Verification (`verify-shadows-final.mjs`, `gpuErrors: []`, `0` NaNs):**

| Scene | Resolution | Base p10 (ms) | Head p10 (ms) | Delta p10 | Base p50 (ms) | Head p50 (ms) | Paired Med | `f16` Parity | `f32` Fallback Parity |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `1440p_hero` | `2560x1440` | `0.7404` | `0.6257` | **`-15.49%`** | `0.9878` | `0.7710` | **`-21.79%`** | `0` bit diffs / `3,686,400` px (`100%`) | `0 gt1U8`, `maxU8=1` (`100% <= 1 U8`) |
| `1440p_dense` | `2560x1440` | `0.9206` | `0.7818` | **`-15.08%`** | `1.1275` | `1.0381` | **`-16.15%`** | `0` bit diffs / `3,686,400` px (`100%`) | `0 gt1U8`, `maxU8=1` (`100% <= 1 U8`) |
| `1080p_hero` | `1920x1080` | `0.3551` | `0.3007` | **`-15.31%`** | `0.3641` | `0.3133` | **`-16.45%`** | `0` bit diffs / `2,073,600` px (`100%`) | `0 gt1U8`, `maxU8=1` (`100% <= 1 U8`) |

### 2. Pareto No-Edits (`HeightfieldPart` & `shadow-sample.wgsl`)

- **`HeightfieldPart` (`heightfield-march.wgsl`):** Measured on Metal 3 R2 (`n=24` timed `hf march` steps across levels `7..4`): baseline `@workgroup_size(8, 8)` runs in `0.0096–0.0115 ms` p10 / `0.0189–0.0191 ms` p50 (`0` GPU errors). `@workgroup_size(16, 4)` (`+2.97%` paired) and `@workgroup_size(32, 2)` (`+4.05%` paired) showed no speedup; unrolled `staysInNew` changed boundary coarse-fallback texels (`99.88% <= 1e-3`). Left untouched.
- **`shadow-sample.wgsl`:** Already uses unrolled 8-level `shadowHfStep(0..7)`, loop-free 4x `textureGatherCompare`, constant-cascade selection, and short-circuiting in `shadowAt`. Left untouched.

## Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: `9/9` files, `81/81` tests passed (`producers.test.ts` updated with `6x2` `contactEvalPair` structure and early-out mathematical equivalence pin across `2,000` random candidate arrays).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated wgsl-compile`: `1/1` passed on Apple Metal 3 (`972 ms`).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/`: `4/4` shadow producer suites (`pass.browser.test.ts` `3/3`, `heightfield.browser.test.ts` `6/6`, `contact.browser.test.ts` `1/1`, `cascade-part.browser.test.ts` `8/8`) and `lit-wiring.browser.test.ts` (`2/3`) passed; pre-existing failure at `src/shadows/lit-wiring.browser.test.ts:184` (1-LSB `TerrainPass` frame-1 `f32` vs frame-2 async `f16` difference) reproduces identically on unmodified `origin/main` (`contact.wgsl` reverted) and does not execute `ContactShadowPass`.
- `pnpm exec biome check packages/render/src/shadows/`: `34` files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: `16/16` checks passed.
- `pnpm --filter @arcward/web run build`: built cleanly.
