# 2026-12-09 — Core Engine Phase-5 Metal 3 X-Ray & Optimization (`WaterfallsPass`, `CloudsPass`, `PostPass`)

**Author:** `render-post` (`antigravity gemini-4-neon-high`)  
**Refs:** `#736`, `#2280`  
**Branch:** `antigravity/perf-736-render-waterfalls-clouds-post-metal3`

## Summary

Profiled all three assigned core engine passes (`WaterfallsPass`, `CloudsPass`, and `PostPass`) on real Apple Metal 3 (`hasF16: true`, `timestamp-query` without quantization, turbo-warmed paired ABBA at `2560x1440` and `1920x1080`, `rgba16float` full-frame parity) and kept **only** empirically verified `>= 5%` wins at `100.0000% <= 1e-3` parity (`0` NaNs, pure-`f32` fallback intact):

1. **`WaterfallsPass` (`packages/render/src/waterfalls/{waterfalls.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`) — SHIPPED (`-8.87%` to `-80.17%` on real Metal 3, `100.0000% <= 1e-3`):**
   - **Hardware Early-Z (`WF_HW_DEPTH = 1`) + read-only-depth coalescing (`depthCompare: 'greater'`, `depthWriteEnabled: false`):**
     - Added lazy `#roDepthPipes` triplet (`ribbon`, `volume`, `billboard`) compiled on demand with `WF_HW_DEPTH: 1` and `depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'greater' }`, keeping `init()` at the original 3 base depthless pipelines.
     - Verified mathematically and empirically across `volume_open`, `volume_occ70`, and `volume_midclip` (cliff bisecting mist volume boxes) that `buildUnitBoxMesh()` transformed by `(axisX, axisY, axisZ)` and `viewProjection` under `frontFace: 'cw', cullMode: 'front'` rasterizes the entry (front) faces of each mist volume box, making hardware `depthCompare: 'greater'` 100% bit-exact for open sky, foreground occlusion, and mid-box terrain clipping alike.
     - Coalesces directly into read-only-depth `sharedColorPass` (`hasDepth && hasReadOnlyDepth === true`) once `#roDepthPipes` resolves (0 `beginRenderPass` calls), and attaches `depthReadOnly: true` on standalone passes.
     - Guarded `fsRibbon` and `fsBillboard` `discard;` statements inside `if (!WF_HW_DEPTH)` so Tint dead-code-eliminates every `discard` on hardware Early-Z pipelines (zero `discard_fragment()` in Metal IR) while preserving identical zero-write semantics on depthless fallback frames, and deferred `fsBillboard`'s `sampleDepthRaw` load past `preAlpha <= 0.003` when `WF_HW_DEPTH` is active.
   - **`fsVolume` ALU & register-pressure optimization (helps open, mid-clipped, and occluded views):**
     - Replaced all 7 `discard;` statements in `fsVolume` with `return vec4<f32>(0.0);` (100% bit-exact under premultiplied-alpha `one / one-minus-src-alpha` blend).
     - Hoisted inscribed-cylinder (`aXY`/`bXY`/`cXY`/`tz0`/`tz1`) and active-step (`iStart..iEnd`) bounds rejection before `ignNoise`, and deferred `mistBaseCol` (`2x hgPhaseW`, `evalMistRainbow`, `evalWarmMistRim`) until **after** the ray-march loop (`if (alpha <= 0.003) return vec4(0.0);`), freeing 3 live `f32` registers across the 12-step loop and skipping phase/rainbow/warm-rim math on missed or empty pixels.
     - Lowered `exp(-max(0.0, q.z + 0.45) * 1.4)` and `exp(-stepTau)` inside the ray-march loop to single-instruction `exp2(...)`.
   - **Pass hygiene & test stabilization:**
     - Added `!ctx.frameUniforms || !ctx.depthView` and standalone `!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'` guards; routed coalesced and standalone viewport/scissor setup through 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, widthPx, heightPx)`; wrapped `pass?.end()` in nested `try/finally` clearing both `#colorAttachment.view` and `#depthAttachment.view`; removed raw `performance.now()` from `encode()` per `tools/check` quality rules.
     - Stabilized a pre-existing `origin/main` 1-LSB Metal 3 specialization warm-up race in `pass.browser.test.ts` (`TerrainPass` `#3066` async pipeline switching between Frame 1 `occBg` and Frame 2 `occWithFall`) with a 1-frame pre-warm while keeping strict `expect(maxPixelDiff(...)).toBe(0)` on both depthless and steady-state `WF_HW_DEPTH=1` `ro-depth` frames.

2. **`PostPass` (`packages/render/src/post/`) — CONFIRMED PARETO (`0` file churn):**
   - Already heavily Metal-3-tuned (`buildTonemapWgsl(true)` `tf16`/`tvec3`, 7 specialization overrides, minimal VS preamble, `textureSampleLevel`, `buildBloomWgsl(true)`, `csDownFused`).
   - R1 Apple Metal 3 ABBA confirmed zero `>= 5%` headroom:
     - `tonemap_f16_aces` (narrowing ACES + pre-ACES blend to `f16`): `1440p` **`+0.17%`** (`1.0365 -> 1.0383 ms`), `1080p` **`+0.50%`** (`0.5937 -> 0.5966 ms`), parity dropped to `99.52%` (`maxAbs 0.002441`).
     - `bloom_fused` (`f16` `quadTile`): `1440p` **`-0.95%`** (`0.1319 -> 0.1306 ms`), `1080p` **`+0.08%`** (`0.0492 -> 0.0492 ms`), parity dropped to `98.21%`.
     - `bloom_up_16x4` (`16x4` vs `8x8` workgroup): `1440p` **`-0.32%`** (`0.0132 -> 0.0131 ms`), `1080p` **`+0.97%`** (`0.0086 -> 0.0087 ms`).
   - Left completely untouched (`0` edits).

3. **`CloudsPass` (`packages/render/src/clouds/`) — CONFIRMED PARETO (`0` file churn):**
   - Already tuned for Metal 3 (`16x2` 32-wide SIMD workgroup in `CLOUD_MARCH_WGSL`, 32x32 sparse indirect tile culling + `isMixed` pure-sky fast path + zero-`discard` AFBC-friendly `CLOUD_COMPOSITE_WGSL`).
   - R1 Apple Metal 3 ABBA (`67.3%` active cloud hit rate at quarter-res `640x360` / `480x270`) confirmed texture-fetch bound with zero `>= 5%` headroom:
     - `clouds_march` `f16` inner Beer-Lambert/scattering (`16x2`): `1440p` **`-1.29%`** (`0.1645 -> 0.1623 ms`), `1080p` **`-0.38%`** (`0.1084 -> 0.1080 ms`), parity dropped to `97.11%` (`maxAbs 0.041992`).
     - `clouds_march` `8x8` workgroup vs `16x2`: `1440p` **`+6.49%`** (`0.1694 -> 0.1804 ms`), `1080p` **`+3.76%`** (`0.1098 -> 0.1140 ms`) — confirmed `16x2` is optimal.
   - Left completely untouched (`0` edits).

## Rejected `WaterfallsPass` Experiments (R1 / R2 Metal 3)

- **Broad `f16` expansion in `vnoise2GradW` / `fsRibbon` shading / `fsVolume` loop (R1):** Reduced `ribbon_open` parity to `88.81%` (`maxAbs 0.486`) and `volume_open` parity to `93.25%` (`maxAbs 0.0132`) due to `f16` gradient perturbation of GGX specular and 12-step accumulation drift. Rejected.
- **4-corner vectorized `hash21W4` (R2):** Saved only ~1% on `volume_open` while FMA contraction differences wrapped `fract()` across integer noise lattice boundaries (`ribbon_open` parity `98.19%`, `maxAbs 0.858`). Rejected.

## Final Verified Live-Worktree vs `origin/main` Apple Metal 3 Measurements (`WaterfallsPass`)

Measured via clock-locked paired ABBA (`8` alternating rounds × `4` reps, turbo warmup, `adapter: metal-3`, `hasF16: true`, `gpuErrors: []`, `0` NaNs):

### `2560x1440`

| Scenario | `live_f16` (`origin/main -> HEAD`) | `fallback_f32` (`origin/main -> HEAD`) | Parity (`<= 1e-3`, `maxAbs`, `nans`) |
| --- | --- | --- | --- |
| `ribbon_occ70` | **`-80.17%`** (`0.8958 -> 0.1777 ms`) | **`-79.78%`** (`0.9108 -> 0.1842 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `billboard_occ70` | **`-77.87%`** (`2.5728 -> 0.5695 ms`) | **`-77.43%`** (`2.7115 -> 0.6120 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `volume_occ70` | **`-50.63%`** (`2.8636 -> 1.4139 ms`) | **`-49.92%`** (`2.9308 -> 1.4677 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `volume_midclip` | **`-13.69%`** (`6.4666 -> 5.5816 ms`) | **`-13.08%`** (`6.7655 -> 5.8803 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `volume_open` | **`-9.05%`** (`7.5450 -> 6.8624 ms`) | **`-8.82%`** (`7.9240 -> 7.2252 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `ribbon_open` | **`-3.51%`** (`0.9090 -> 0.8770 ms`) | **`-3.36%`** (`0.9343 -> 0.9029 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `billboard_open` | `-0.49%` (`2.8444 -> 2.8306 ms`) | `-1.09%` (`2.9879 -> 2.9553 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |

### `1920x1080`

| Scenario | `live_f16` (`origin/main -> HEAD`) | `fallback_f32` (`origin/main -> HEAD`) | Parity (`<= 1e-3`, `maxAbs`, `nans`) |
| --- | --- | --- | --- |
| `ribbon_occ70` | **`-76.58%`** (`0.4977 -> 0.1166 ms`) | **`-78.33%`** (`0.5211 -> 0.1129 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `billboard_occ70` | **`-74.01%`** (`1.4738 -> 0.3830 ms`) | **`-74.19%`** (`1.5440 -> 0.3985 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `volume_occ70` | **`-50.97%`** (`1.6825 -> 0.8249 ms`) | **`-50.50%`** (`1.7323 -> 0.8576 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `volume_midclip` | **`-12.37%`** (`3.6103 -> 3.1637 ms`) | **`-12.10%`** (`3.7933 -> 3.3343 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `volume_open` | **`-8.87%`** (`4.2901 -> 3.9097 ms`) | **`-8.71%`** (`4.5161 -> 4.1228 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000488, nans=0`) |
| `ribbon_open` | **`-3.12%`** (`0.5258 -> 0.5094 ms`) | **`-3.43%`** (`0.5330 -> 0.5147 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |
| `billboard_open` | `+0.50%` (`1.6145 -> 1.6226 ms`) | `-0.75%` (`1.7061 -> 1.6933 ms`) | `100.0000%` (`gt1=0, maxAbs=0.000000, nans=0`) |

## Verification

- `pnpm exec biome check` on touched `.ts` files: `0` fixes/warnings.
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls`: `7/7` files, `40/40` tests PASS.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/waterfalls/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `7/7` tests PASS in `2.05s` on real Apple Metal 3 (`waterfalls-128x72.json` golden `0.88%` diff, `maxPixelDiff === 0` on both depthless and steady-state `WF_HW_DEPTH=1` `ro-depth`, `42°` rainbow `chromaDelta=58`, `wgsl-compile` PASS).
- `node tools/check/src/cli.ts`: `17/17` PASS after rebase onto green `origin/main`.
- `pnpm --filter @arcward/web run build`: PASS.
- `#8544` IP audit across all changed files: `0` hits.
