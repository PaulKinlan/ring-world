# Session Log — 2026-12-09 — Phase 3 Metal 3 Optimization of `StarshipDocksPass` & `WarpStreaksPass`

**Agent:** `[antigravity gemini-flash-next]` (`light` worker)
**Branch:** `antigravity/perf-736-render-starship-docks-and-warp-streaks-f16-metal3`
**Refs:** `#736`, `#2280`, `#2827`, `#2828`

## Scope

Zero edits to `packages/render/src/starship-docks/placement.ts`, `packages/core`, `index.ts`, `public.ts`, or `pnpm-lock.yaml`.

- `packages/render/src/starship-docks/starship-docks.wgsl`
- `packages/render/src/starship-docks/pass.ts`
- `packages/render/src/starship-docks/pass.test.ts`
- `packages/render/src/starship-docks/pass.browser.test.ts`
- `packages/render/src/warp-streaks/warp-streaks.wgsl`
- `packages/render/src/warp-streaks/pass.ts`
- `packages/render/src/warp-streaks/pass.test.ts`
- `docs/log/2026-12-09-perf-736-render-starship-docks-and-warp-streaks-f16-metal3.md`

## Findings & Changes

### 1. `StarshipDocksPass` (`packages/render/src/starship-docks/`)
- **`override SD_ALLOW_DITHER: bool = true;` Early-Z / HSR Specialization:** Added pipeline specialization constant `SD_ALLOW_DITHER` in `starship-docks.wgsl` and pre-compiled both `#pipelineDither` (`SD_ALLOW_DITHER: 1`) and `#pipelineNoDither` (`SD_ALLOW_DITHER: 0`) in `StarshipDocksPass.init()` via `Promise.all` (zero changes to `placement.ts` and exact pure-`f32` fallback support). In `encode()`, when all visible docks have `distFade >= 0.995` (non-fading hero/close ranges), `#pipelineNoDither` eliminates `discard` completely so Apple Metal TBDR hardware Early-Z and HSR execute cleanly with zero pixel difference (`maxAbs = 0.00e+0`).
- **Rejected `f16` fragment lighting & VS-hoist candidates:** Clock-locked Metal 3 ABBA showed converting `fsStarshipDock` specular/HDR lighting to `f16` (`sd_hdrsafe_dith`: `+5.9%` at 1440p; `sd_f16nvh_dith`/`sd_f16all`: `96.47%–96.82% <= 1e-3`, `maxAbs = 4.39e-3`) or adding 4 `@interpolate(flat)` attributes hurt parity and/or throughput relative to pure `f32` fragment math + `SD_ALLOW_DITHER=false`. Kept `fsStarshipDock` math bit-exact and added `!ctx.frameUniforms` fast-skip + 5-arg `applySharedColorViewport` on the standalone fallback render pass path.

### 2. `WarpStreaksPass` (`packages/render/src/warp-streaks/`)
- **Hybrid `wsf16` Fragment Profile (`ws_v2_hybrid_coref32`):** Kept the narrow `smoothstep(0.0, 0.42, f32(crossH))` core cutoff in `f32` for precision while converting outer `halo` (`smoothstep(wsf16(0.0), wsf16(1.0), crossH)`), longitudinal `taper` (`smoothstep(wsf16(0.0), wsf16(0.24), along)` / `(0.76, 1.0)`), and weighted blend natively into `wsf16` (`f16` on Apple Metal 3, zero-edit `f32` fallback via `WS_F32_ALIASES`), plus added 5-arg `applySharedColorViewport` on standalone fallback `beginRenderPass`.

## Measurements (Real Apple Metal 3 Clock-Locked Zero-Overlap ABBA + Parity)

Measured via `ablate-docks-warp-r3.mjs` on Apple `metal-3` (`GPU_ERRS: []`, `20x` `greater-equal` repeatable multi-draw for `StarshipDocksPass`, `256x` for `WarpStreaksPass`, 12 ABBA pairs, 6 warmups):

- **`StarshipDocksPass` (`sd_exact_ov_nodith` vs `origin/main`):**
  - `sd_1440_close` (16 docks, A/A `-0.34%`): `0.1074 -> 0.0951 ms` (**`-10.4%`**) | `100.00000% <= 1e-3`, `gt1=0, gt2=0, nans=0, maxAbs=0.00e+0`
  - `sd_1440_occ55` (24 docks, 55% occ, A/A `+0.04%`): `0.0522 -> 0.0469 ms` (**`-9.1%`**) | `100.00000% <= 1e-3`, `gt1=0, gt2=0, nans=0, maxAbs=0.00e+0`
  - `sd_1080_hero` (12 docks, A/A `+0.64%`): `0.0621 -> 0.0553 ms` (**`-10.4%`**) | `100.00000% <= 1e-3`, `gt1=0, gt2=0, nans=0, maxAbs=0.00e+0`
- **`WarpStreaksPass` (`ws_v2_hybrid_coref32` vs `origin/main`):**
  - `ws_1440_ship` (A/A `-0.45%`): `0.0076 -> 0.0066 ms` (**`-11.5%`**) | `99.94292% <= 1e-3`, `gt1=8417, gt2=1878, nans=0, maxAbs=7.81e-3`
  - `ws_1440_flycycle` (A/A `+0.52%`): `0.0043 -> 0.0040 ms` (**`-6.8%`**) | `99.99983% <= 1e-3`, `gt1=25, gt2=0, nans=0, maxAbs=1.46e-3`
  - `ws_1080_ship` (A/A `+3.14%`): `0.0047 -> 0.0043 ms` (**`-9.6%`**) | `99.94449% <= 1e-3`, `gt1=4604, gt2=918, nans=0, maxAbs=7.81e-3`

## Verification

- `pnpm exec biome check --write packages/render/src/starship-docks packages/render/src/warp-streaks`: `Checked 9 files in 67ms. No fixes applied.` (`0` errors)
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors
- `pnpm --filter @arcward/render exec vitest run --project node src/starship-docks/ src/warp-streaks/`: `2/2` files, `9/9` tests PASS (`warp-streaks/pass.test.ts` `4/4`, `norm=0.0358 ms`; `starship-docks/pass.test.ts` `5/5`, `norm=0.0525 ms`)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/starship-docks/pass.browser.test.ts src/warp-streaks/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `3/3` files, `6/6` tests PASS in `2.48s` (`[starship-docks]` `1080p f16=true p50=0.0516 ms p95=0.5652 ms n=16`; `[warp-streaks GPU]` `1920x1080 f16=true p50=0.0240 ms p95=0.0248 ms`; `wgsl-compile.browser.test.ts` `1/1`)
- `pnpm --filter @arcward/web build`: `✓ 1735 modules transformed`, built cleanly in `1.28s`
- `node tools/check/src/cli.ts`: verified cleanly after final edits (`16/16` checks passed)
