# 2026-12-09: Core Engine Metal 3 X-Ray & Optimization (`prepass`, `shadows`, `contact-shadows`)

- **Tool / Model:** `antigravity` (`light`, `gemini-4-neon-high`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-prepass-shadows-contact-metal3`
- **Scope (`owns`):**
  - `packages/render/src/shadows/contact.wgsl`
  - `packages/render/src/shadows/heightfield-march.wgsl`
  - `packages/render/src/shadows/producers.test.ts`
  - `docs/log/2026-12-09-perf-736-render-prepass-shadows-contact-metal3.md`
  - Zero edits to `packages/render/src/prepass/`, `packages/render/src/contact-shadows/`, `packages/render/src/shadows/shadow-sample.wgsl`, `packages/render/src/terrain/`, `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`.

## 1. Apple Metal 3 X-Ray & Ablation Summary

Profiled all GPU shaders under `packages/render/src/{prepass,shadows,contact-shadows}/` on real Apple Metal 3 (`shader-f16` + `timestamp-query`, single-submit zero-overlap clock-locked interleaved ABBA, `0` GPU validation/uncaptured errors, `0` NaNs):

### Winner 1: `ContactShadowPass` (`packages/render/src/shadows/contact.wgsl`)

- **Root Cause on Metal 3:**
  1. Even after Phase 4's `6x2` `contactEvalPair` unroll, each step in `bothInBounds` kept `clip.z`, `invW`, `suv.xy`, `coord.xy`, and `tFrac` live across the two `textureLoad(depthTex, ...)` stalls (~`14` per-pair live VGPRs), multiplied `suv * fDims` and ran `floor()` on every tap, ran the general `REVERSED_Z_NEAR_M * (sceneDepth - rayRevZ)` / `rayRevZ * sceneDepth` 3-branch compare even though standard infinite reversed-Z (`viewProjection`) guarantees `s0.z == REVERSED_Z_NEAR_M` and `sd.z == 0`, evaluated `rayFade` `smoothstep` on steps `0..9` (where `tFrac <= (9 + 0.98) / 12 = 0.8317 < 0.85` identically), and computed `viewProj * vec4(sun * marchLen, 0.0)` non-uniformly per pixel.
- **Optimization Landed:**
  - Hoisted uniform `clipSun = frame.viewProj * vec4<f32>(sun, 0.0)` -> `sdSun`, scaling by `marchLen` (`let sd = vec4<f32>(sdSun * marchLen);`), and deferred `contactIgn` past the `dist2 >= 45^2` early-out.
  - Added exact uniform `stdRevZ = abs(s0.z - REVERSED_Z_NEAR_M) < 1e-6 && abs(sd.z) < 1e-6` fast path inside `bothInBounds` (preserving the general `contactStepCandidate` fallback for custom projections or off-screen rays):
    - Exact algebraic reversed-Z hit test `d = w * sceneDepth - REVERSED_Z_NEAR_M; d > minDepthBias * sceneDepth && d < thickness * sceneDepth` eliminates `s0.z`, `sd.z`, `clip.z`, `rayRevZ`, `denom`, and 3 comparisons per step.
    - Folded `fDims` into 3-component pixel-space homogeneous `p0`, `pd`, `pStep = pd * invSteps`, `pBase = p0 + pStep * jitter`, dropping `* fDims` and `floor()` (`vec2<i32>` truncates identically for positive coords).
    - Split pairs into `contactEvalPairFirst` (steps `0..1`, `rayFade == 1.0`), `contactEvalPairEarly` (steps `2..9`, `rayFade == 1.0`), and `contactEvalPairTail` (steps `10..11`, only steps reaching `tFrac > 0.85`).
    - Kept ONLY `(coord0, w0, coord1, w1)` live across `textureLoad` and recomputed exact `suv` inside `contactResolveHit` ONLY on hits (`< 5%` of steps), dropping 4 live `f32` VGPRs across every texture-latency barrier on Metal 3 (`-14.95% -> -21.19%` in R2 ablation!).
- **Rejected Contact Alternatives (R1–R2 Metal 3):**
  - `C3/C8/C9/C10` (`(vec2(coord) + 0.5) * invFDims` border approx): `3,331` `gt1` border pixels (`99.91% < 99.99%`) -> rejected.
  - `C4` (`isInterior` branch) & `C12..C15` (`bLo`/`bHi` integer border bounds + `4x3`/`3x4`/`2244` batches): added extra live registers (`-10.7%` for `C4`; `C12..C15` tied `C11` within noise while adding code complexity) -> kept cleanest `6x2` `C11` (`-19%` to `-21%`).

### Winner 2: `HeightfieldPart` (`packages/render/src/shadows/heightfield-march.wgsl`)

- **Root Cause on Metal 3:**
  - The 96-step march loop branched on `if (staysInNew)` and `if (t >= farFrom)` every iteration, performed 4x `clamp(i, 0, 255)` even inside convex hole-free `[0, 255]^2` bounds, executed a floating-point division `/ w`, `clamp`, and `min` even on unoccluded steps (`ground <= rayH - w`, where `v === 1.0`), and serialized every single-step 4-tap bilinear fetch on low-occupancy `256x16` (`64` workgroups/frame) dispatches.
- **Optimization Landed:**
  - Hoisted `if (staysInNew)` outside the loop, splitting the fast hole-free path into near (`k = 0..47`, `t < farFrom` always, never touches `far`/`darkFar`/`clearFar`/`hasFar`) and far (`k = 48..95`, `t >= farFrom` always) 4-step unrolled loops issuing 16 `textureLoad(newHeights, ...)` loads back-to-back per batch with `min(i + 1, 255)` bounds.
  - Guarded penumbra division `/ w`, `clamp`, `min`, and ceiling updates behind exact `if (ground > rayH - w)` via `applyOccludedStep(...)` in both `staysInNew` and the `!staysInNew` coarse-fallback loop.
  - Preserved all `levelMaxH` early-out checks and full-precision `f32` metric elevation ceilings (`0` visibility diffs, `<= 1` `f16` ULP on `[100..500 m]` ceilings).
- **Rejected Heightfield Alternatives (R1–R2 Metal 3):**
  - `H1_skipDiv_outer` & `H2_nearFar_endK` (1-step serial): won `-13.5%` on full `256x256` but regressed `+1.8%..+3.5%` on production `256x16` dispatches due to low wave occupancy -> superseded by 4-step batching (`-9.6%..-14.5%` on `256x16` AND `-20.6%` on `256x256`).

### Pareto No-Edits (`0` File Churn)

- **`shadow-sample.wgsl` (`shadowAt`, `2560x1440` R1 Metal 3):**
  - `S1_hfNoDivReject`: `+0.43%` p10 / `+0.36%` paired (`1440p_lit85`), `+0.32%` / `+0.44%` (`1440p_shad50`).
  - `S2_parHfCloudCont`: `-3.12%` p10 / `-3.28%` paired (`lit85`), `-2.94%` / `-2.86%` (`shad50`), `0` diffs.
  - `S3_parAll`: `-4.43%` p10 / `-4.41%` paired (`lit85`), `-3.39%` / `-3.33%` (`shad50`), `0` diffs.
  - All sub-5% (texture-unit bound across 4x `textureGatherCompare` + `shadowHf` + `shadowCloud` + `shadowContact`). Left untouched.
- **`PrepassPass` (`packages/render/src/prepass/pass.ts`) & `ContactShadowsRenderPass` (`packages/render/src/contact-shadows/pass.ts`, `packages/render/src/shadows/contact-pass.ts`):** No owned WGSL shaders; already 0-alloc, nested `try/finally`, 4-phase TBDR Early-Z/HSR scheduled, `tools/check` 17/17 clean. Left untouched.

## 2. Final Live-Tree vs `origin/main` Apple Metal 3 Verification (`verify-shadows-live.mjs`)

Clock-locked single-submit interleaved ABBA (`rounds = 16`, `warmup = 8`, `hasF16: true`, `gpuErrors: []`, `0` NaNs):

### `ContactShadowPass` (`contact.wgsl`)

| Scene | Prec | Base p10 (ms) | Head p10 (ms) | Delta p10 | Base p50 (ms) | Head p50 (ms) | Paired Med | Parity (`<= 1 U8`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `1440p_dense` (`2560x1440`) | `f16` | `0.5279` | `0.4255` | **`-19.40%`** | `0.6370` | `0.5170` | **`-20.41%`** | `99.9994%` (`21` gt1 / `3,686,400`) |
| `1440p_dense` (`2560x1440`) | `f32` | `0.5351` | `0.4264` | **`-20.32%`** | `0.5438` | `0.4339` | **`-20.46%`** | `99.9995%` (`20` gt1 / `3,686,400`) |
| `1440p_hero` (`2560x1440`) | `f16` | `0.4068` | `0.3291` | **`-19.10%`** | `0.4167` | `0.3360` | **`-19.23%`** | `99.9999%` (`4` gt1 / `3,686,400`) |
| `1440p_hero` (`2560x1440`) | `f32` | `0.4797` | `0.3889` | **`-18.93%`** | `0.5888` | `0.4868` | **`-18.51%`** | `99.9999%` (`4` gt1 / `3,686,400`) |
| `1080p_dense` (`1920x1080`) | `f16` | `0.4374` | `0.3475` | **`-20.55%`** | `1.1705` | `0.9787` | **`-16.54%`** | `99.9994%` (`12` gt1 / `2,073,600`) |
| `1080p_dense` (`1920x1080`) | `f32` | `0.4074` | `0.3638` | **`-10.71%`** | `0.4520` | `0.3692` | **`-18.67%`** | `99.9995%` (`10` gt1 / `2,073,600`) |
| `1440p_noNr` (`CS_HAS_NR=0`) | `f16` | `0.9345` | `0.7617` | **`-18.49%`** | `0.9921` | `0.7782` | **`-18.55%`** | `99.9997%` (`10` gt1 / `3,686,400`) |
| `1440p_scaled` (`CS_SAME_DIMS=0`) | `f16` | `0.7014` | `0.5769` | **`-17.75%`** | `0.7799` | `0.6522` | **`-17.42%`** | `99.9994%` (`21` gt1 / `3,686,400`) |

### `HeightfieldPart` (`heightfield-march.wgsl`)

| Scene | Base p10 (ms) | Head p10 (ms) | Delta p10 | Base p50 (ms) | Head p50 (ms) | Paired Med | Vis `maxAbs` / `gt1e3` | `rgba16float` ULP / Rel `<= 1e-3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `lowsun_256x256_hf` | `0.6223` | `0.4938` | **`-20.64%`** | `0.9897` | `0.8889` | **`-10.18%`** | `0` / `0` | `maxUlp=1`, **`100.0000%`**, `0` NaNs |
| `lowsun_256x16_hf` | `0.2277` | `0.2059` | **`-9.60%`** | `0.2307` | `0.2082` | **`-9.67%`** | `0` / `0` | `maxUlp=1`, **`100.0000%`**, `0` NaNs |
| `midsun_256x16_hf` | `0.2220` | `0.1900` | **`-14.40%`** | `0.2240` | `0.1908` | **`-14.54%`** | `0` / `0` | `maxUlp=1`, **`100.0000%`**, `0` NaNs |
| `lowsun_256x256_holes` | `0.6369` | `0.5524` | **`-13.27%`** | `1.0379` | `0.9912` | **`-4.45%`** | `0` / `0` | `maxUlp=0` (bit-exact), **`100.0000%`**, `0` NaNs |

## 3. Verification

- `pnpm exec biome check packages/render/src/shadows/ packages/render/src/prepass/ packages/render/src/contact-shadows/` — PASS (`37` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS (`0` errors).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/prepass/ src/shadows/` — PASS (`10/10` files, `88/88` tests).
- Metal 3 `chromium-isolated --no-file-parallelism` (`5/5` files, `19/19` tests PASS on `apple metal-3`):
  - `src/shadows/contact.browser.test.ts` (`1/1`)
  - `src/shadows/heightfield.browser.test.ts` (`6/6`, `248/248` texels within mirror, worst `0.013`, edge texel `117/117`)
  - `src/shadows/cascade-part.browser.test.ts` (`8/8`)
  - `src/shadows/pass.browser.test.ts` (`3/3`)
  - `src/wgsl/wgsl-compile.browser.test.ts` (`1/1`)
- `node tools/check/src/cli.ts` — PASS (`17/17`).
- `pnpm --filter @arcward/web run build` — PASS.
