# 2026-12-09 — Fix volumetric cloud grazing Venetian-blind slicing (#1207)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1207`
- **Branch:** `antigravity/fix-1207-clouds-grazing-slicing`

## Root Cause
During live Apple Metal 3 inspection of `kulnon-berosrus/ba-bil` horizon views (`quality=high`, default-on M1.5 `render-clouds`), isolated distant cumulus towers (`~2°–6°` elevation, `t0 ≈ 20–40 km`) exhibited horizontal Venetian-blind slicing separated by clear-sky gaps even after 16-frame temporal accumulation:

1. In `packages/render/src/clouds/pass.ts` (`CLOUD_MARCH_WGSL`), `CLOUD_MAX_EMPTY_STRIDE = 4` (`hero`) and `2` (`laptop`) jumped `i += stride` on empty steps regardless of `dt`. At `t0 = 25–40 km`, `baseStepM = max(160.0, t0 * 0.024)` produced `dt ≈ 600–960 m`, so `stride = 4` leapt `2.4–3.8 km` per iteration while `jit` only covered `[0, 1) * dt`. That left `1.8–2.9 km` permanent un-jittered blind zones wider than an isolated cumulus tower, sweeping across scanlines as `t0(dir.z)` varied vertically.
2. `baseStepM = max(160.0, t0 * 0.024)` also stopped grazing `hero` rays around `50–56` steps out of the `96`-step hero budget.

## Changes
- `packages/render/src/clouds/pass.ts` (`CLOUD_MARCH_WGSL`):
  - Tightened `baseStepM` scaling to `max(150.0, t0 * 0.016)` so `hero` uses its `96`-step budget cleanly on distant horizon clouds while `laptop` stays bounded at `32` steps.
  - Added physical metre-capped empty-space strides: `maxCloudEmptyStride = clamp(i32(420.0 / max(dt, 1.0)), 1, min(CLOUD_MAX_EMPTY_STRIDE, 2))` inside cloudy weather (`!fastSkip`) and `maxFastSkipStride = clamp(i32(900.0 / max(dt, 1.0)), 1, CLOUD_MAX_EMPTY_STRIDE)` outside the weather/height envelope (`fastSkip`, strictly `< 1.25 km` weather texel).
  - Added one-shot per-pixel/per-frame phase jitter (`skipPhased`) when entering a multi-step skip (`targetStride > 1` with `cu.controls.z > 0.5`), preserving exact rewind to `i_prev + 1` on `hitCoarse` so all residue classes mod `targetStride` are sampled with 0% blind zones.
- `packages/render/src/clouds/model.ts` & `packages/render/src/clouds/model.test.ts`:
  - Exported `CLOUD_EMPTY_CLOUD_MAX_JUMP_M`, `CLOUD_EMPTY_FAST_MAX_JUMP_M`, and pure mirror `cloudMarchStepConfig(...)` with unit tests covering hero/laptop grazing rays, overhead fast-skip preservation, degenerate inputs, and WGSL wiring.

## Verification & Real Apple Metal 3 Measurements
- **Live visual verification (`/r/kulnon-berosrus/ba-bil/0,0?class=small&t=0.435&look=167,-11` & `look=167,6`, `1280×720 high`, Chrome Apple Metal 3):**
  - Before: horizontal Venetian-blind stripes cutting across isolated left and center-left cumulus towers.
  - After: 100% smooth, solid billowing volumetric cumulus silhouettes with zero horizontal slicing.
- **Apple Metal 3 `great-noon-walk` (`1920×1080 high`, `4s`, Chrome `159.0.8154.6`, `--enable-dawn-features=disable_timestamp_query_quantization`):**
  - Before: `gpu.clouds` `p50 = 0.11 ms`, `p95 = 0.16 ms` (`render.frame` `p50 = 1.21 ms`).
  - After: `gpu.clouds` **`p50 = 0.17 ms`, `p95 = 0.31 ms`** vs **`1.40 ms` hero budget** (`8.2×` under budget; `render.frame` `p50 = 1.12 ms`).
- **Checks:** `node tools/check/src/cli.ts`, `@arcward/render` `typecheck`, `lint`, Node Vitest (`src/clouds/`), Chromium WebGPU (`src/clouds/pass.browser.test.ts`), and `node tools/bench/visual/cli.ts --hardware` (`4/4 PASS`).
