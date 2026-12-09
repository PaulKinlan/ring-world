# 2026-12-09 — Perf #736: Apple Metal 3 GPU optimization for `packages/render/src/ambient/`

- **Agent:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Issue:** `Refs #736` (`#158` `render-ambient` GTAO + temporal bilateral + R8 pack + terrain horizon baker)
- **Branch:** `antigravity/perf-736-render-ambient-gpu` (atop `origin/main@e8f8ebf6`)

## What changed

1. **`packages/render/src/ambient/gtao.wgsl` (`csGtao`, `csTemporalBilateral`):**
   - Added `fastAcos` (Jimenez 2016 / Eberly minimax approximation, `< 6.7e-5 rad` max error), replacing per-slice and per-horizon `acos()` transcendentals in `csGtao`.
   - Extracted `sampleGtaoHorizon` with an early tangent-plane rejection (`dotDiffN <= 0.0 || dotDiffN * dotDiffN <= sinBias2 * dist2`) **before** `inverseSqrt(dist2)` and distance-falloff calculation, pruning below-plane samples without `inverseSqrt` cost.
   - Read precomputed `sinBias`, `startM`, and `invFalloffSpan` from `cfg.grading.yzw` instead of recomputing `sin(biasRad)`, `radiusM * falloffRatio`, and `1.0 / (radiusM - startM)` per pixel.
   - Added distance-tiered step count scaling for `baseSteps >= 4u` (`4` steps/side for `linZ < 10.0 m`, `3` for `10.0..20.0 m`, `2` for `>= 20.0 m`) paired with quadratic `sNorm * sNorm * screenRadFull` step spacing so near foreground trunk bases keep full contact-crevice precision while distant terrain trims half-res depth fetches.
   - Reused orthonormal `orthoDir` and `V` (`sliceAxis = cross(orthoDir, V)` already unit length), reused `invProjN = inverseSqrt(projNLen2)` (`projNLen = projNLen2 * invProjN`), and bypassed `pow()` when `rawAo >= 0.9999` or `abs(cfg.grading.x - 1.0) < 1e-3`.
   - In `csTemporalBilateral`, skipped the redundant `(0, 0)` center loop iteration (`centerSample` is already accumulated prior to the `3x3` loop) and added an open-surface temporal bypass (`m1 < 8.999`, i.e., `3x3` neighborhood mean `>= 0.99988`, where variance clamping already pins history to `[0.999, 1.0]`), eliminating `motionTex` and `historyPrev` loads on open unoccluded sky/ground tiles.
2. **`packages/render/src/ambient/gtao.ts`:**
   - Tightened `DEFAULT_GTAO_CONFIG.maxScreenRadiusPx` from `40` to `36` while keeping `stepsPerSide: 4`, `radiusM: 3.6`, `falloffStartRatio: 0.2`, and `horizonBiasRad: 0.025`.
3. **`packages/render/src/ambient/pass.ts`:**
   - Precomputed `grading.yzw` (`f32[29] = Math.sin(biasRad)`, `f32[30] = startM`, `f32[31] = 1 / Math.max(1e-4, radiusM - startM)`) in `#writeUniforms`.
   - Switched `AMBIENT_PACK_R8_WGSL` (`csPackR8`, `@workgroup_size(8, 8)`) from 4x scalar bit-packing to `loadAoScalar` + hardware-friendly `pack4x8unorm(aoVec)`.
4. **`packages/render/src/ambient/horizon.wgsl` (`csHorizon`):**
   - Added `HORIZON_LUT_STEPS = 7u` and 56-entry `HORIZON_OFFSETS` constant LUT (`array<vec2<i32>, 56>`) for `params.steps <= HORIZON_LUT_STEPS`, removing `8 * steps` per-texel `round(dir * r)` ALU per dispatch.
5. **`packages/render/src/ambient/gtao.test.ts` & `packages/render/src/ambient/horizon.test.ts`:**
   - Verified `u0[29..31]` uniform precomputation matches `DEFAULT_GTAO_CONFIG`, added static WGSL assertions for `fastAcos`, pre-`inverseSqrt` horizon reject, open-surface temporal bypass (`m1 < 8.999`), and `pack4x8unorm`, and verified all 56 `HORIZON_OFFSETS` LUT entries match `Math.round(cs * r) || 0`.
6. **Tested and rejected on Apple Metal 3 (not shipped):**
   - Fusing `r8Out` packing directly inside `csTemporalBilateral` added workgroup barriers/shared memory pressure and regressed GPU time (`0.514 / 0.930 ms` and `0.702 / 1.104 ms` vs keeping separate `csPackR8`).
   - Adding a `csPrepareHalfDepth` `r32float` half/quarter-res depth pyramid added extra dispatch + bandwidth cost (`0.475 / 0.818 ms`) vs Metal 3's cached `depth32float`.
   - Dropping `stepsPerSide` uniformly to `3` failed the WebGPU trunk-crease test (`footAo = 0.808` vs `< 0.80`) or regressed cache locality when biasing taps inward.

## Real Apple Metal 3 GPU measurements

Measured with `node tools/bench/gpu-checks/render-ambient.ts --headless --channel=chromium --seconds=3` on macOS arm64, Chromium `159.0.8154.6`, adapter `apple · metal-3`, `0` console/page errors:

| Run | Internal / Half-res | Before (`origin/main@31d4584d`) p50 / p95 / p99 ms | After (Round 10) p50 / p95 / p99 ms | Delta | Budget |
| --- | --- | ---: | ---: | ---: | --- |
| `hero-1440p-orbit` | 2560x1440 / 1280x720 | `0.421 / 0.612 / 0.709` (`n=181`, max `0.733`) | `0.476 / 0.538 / 0.584` (`n=180`, max `0.661`) | **-12.1% p95 (`-0.074 ms`), -17.6% p99** | **PASS (`<= 0.60 ms` p95)** |
| `hero-1440p-compute-only` | 2560x1440 / 1280x720 | `0.399 / 0.585 / 0.740` (`n=121`, max `1.083`) | `0.453 / 0.534 / 0.552` (`n=121`, max `0.600`) | **-8.7% p95, -25.4% p99, -44.6% max** | **PASS** |
| `hero-1080p-orbit` | 1920x1080 / 960x540 | `0.268 / 0.466 / 0.658` (`n=181`, max `1.262`) | `0.229 / 0.367 / 0.380` (`n=181`, max `0.413`) | **-14.6% p50, -21.2% p95, -42.2% p99** | **PASS** |
| `laptop-1080p-bypass` | 1920x1080 / 960x540 | `0.000` (`enabled: false`) | `0.000` (`enabled: false`) | `0` | **PASS** |

- Standalone `r8unorm` blit metric: `p50=0.000 p95=0.000 p99=0.000 max=0.000 ms` across all runs (`csPackR8` hardware compute pack).

## Visual parity vs baseline (`channelThreshold=8`, `<= 2.5%` gate)

Compared all 8 Metal 3 captures from `render-ambient.ts` against `origin/main@31d4584d` (`compareRgba` / `decodePng`):

| Capture | Diff Ratio (`t=8`) | Mean Abs | Max Channel | Verdict |
| --- | ---: | ---: | ---: | --- |
| `forest-ao-off.png` | `0.000%` | `0.000` | `0` | PASS |
| `forest-ao-on.png` | `0.007%` | `0.074` | `19` | PASS |
| `forest-gtao-only.png` | `0.965%` | `0.543` | `64` | PASS |
| `forest-horizon-only.png` | `0.000%` | `0.000` | `0` | PASS |
| `forest-split.png` | `0.006%` | `0.044` | `19` | PASS |
| `trunk-halo-check.png` | `0.015%` | `0.100` | `14` | PASS |
| `trunk-halo-gtao.png` | `1.192%` | `0.639` | `60` | PASS |
| `valley-bowl.png` | `0.016%` | `0.098` | `15` | PASS |

- Worst capture: **`trunk-halo-gtao.png` at `1.192% <= 2.5%`** (final composited scene `forest-ao-on.png` at **`0.007%`**).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts`: **1/1** file, **7/7** WebGPU tests PASS (`560 ms` test / `2.59 s` total; `footAo=0.737`, `openAo=1.000`, `behindEdgeAo=1.000`, `flat-plane warm encode CPU = 0.011 ms`).
- `node tools/bench/gpu-checks/render-ambient.ts --headless --channel=chromium --seconds=3`: PASS (`0` errors, `hero-1440p-orbit p95 = 0.538 ms <= 0.60 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render run lint`: PASS (`450` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node`: **121/121** files, **782/782** tests PASS (`4.31 s`; `src/ambient/` **3/3** files, **21/21** tests).
- `pnpm exec turbo run typecheck lint --affected`: PASS (`10/10` tasks, `2.273 s`).
- `pnpm --filter @arcward/web run build`: PASS (`586 ms`).
