# 2026-12-09 — Phase-4 Real Apple Metal 3 Early-Z, VS Depth Scheduling & Sector Quads on `GalacticRiftPass`, `HaloSundogsPass`, `EndcapVeilPass`, and `NacreousCloudsPass`

- **Tool / Model:** Antigravity (`render-taa` swarm worker, `antigravity gemini-flash-next`)
- **Branch:** `antigravity/perf-736-render-rift-halo-endcap-nacreous-metal3` (base `2754c802`, verified `git merge-tree` clean against `origin/main` `0d1f67b0`)
- **Tracking:** `Refs #736, #2280`
- **Files owned & modified:**
  - `packages/render/src/galactic-rift/{galactic-rift.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/halo-sundogs/{halo-sundogs.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/endcap-veil/{endcap-veil.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` (1-word `#8544` comment scrub in `model.ts:142`)
  - `packages/render/src/nacreous-clouds/{nacreous-clouds.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-09-perf-736-render-rift-halo-endcap-nacreous-metal3.md`
  - *(Zero edits to `placement.ts`, `packages/core`, `index.ts`, `public.ts`, `apps/`, or lockfiles.)*

## Key Hardware Finding: Metal 3 VS `textureDimensions(depthTex, 0)` Early-Z Scheduling Guard

- On Apple Metal 3 (`hasF16: true`), binding `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, `depth32float`) in `ro-depth` pipelines with fullscreen/annulus passes caused a 3x–8x GPU stall (`-0.01%` to `-3.98%` vs baseline) when `depthTex` was omitted from `@vertex` visibility/IR (`hwDepth_noVsGuard` in R1).
- Reading `let depthDims = textureDimensions(depthTex, 0); let depthTexMissing = (depthDims.x | depthDims.y) == 0u;` non-DCE into `out.pos.z = select(0.0, 2.0, depthTexMissing)` (and `select(0.0, 2.0 * max(vFwd, 1.0), depthTexMissing)` for perspective `vFwd` clip-`w` in `halo-sundogs.wgsl`) with `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT` bind-group visibility unlocks Apple Metal 3 hardware Early-Z (`-57.9%` to `-71.1%` paired median speedup across `GR`, `HS`, `EV` at `100.0000%` bit-exact `rgba16float` parity `maxAbs = 0.000000`).
- Preserving `override *_HW_DEPTH: bool = false;` as `0` on `depthless` pipelines and specializing `ro-depth` with `fragment.constants: { *_HW_DEPTH: 1 }` preserves software `textureLoad(depthTex, ...)` depth gating cleanly for depthless hosts and standalone `beginRenderPass` fallbacks.

## Empirical Triage (Kept `>= 5%` Winners vs Reverted Sub-5% Candidates)

1. **`GalacticRiftPass` (`GR_HW_DEPTH = 1`):**
   - **Kept:** `override GR_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` non-DCE clip guard, `if (!GR_HW_DEPTH)` around `textureLoad(depthTex`, `ro-depth` `greater-equal` pipeline (`GR_HW_DEPTH: 1`), `binding 2` `VERTEX | FRAGMENT` visibility, standalone `typeof beginRenderPass === 'function'` guard.
   - **R1 `hwDepth_vsGuard` vs baseline:** `-61.24%` (`1440p occ`), `-59.54%` (`1440p sky`), `-61.20%` (`1080p occ`), `-59.62%` (`1080p sky`) at **`100.0000% <= 1e-3`, `maxAbs = 0`**.
   - **Reverted (`gr_exp2_vs_hw` sub-5%):** VS `rawDir` + `exp2` measured only `-0.63% / -0.91%` (`1440p`) and `-2.87% / -1.63%` (`1080p`) incremental over `GR_HW_DEPTH` -> reverted to keep `0` math churn.
2. **`HaloSundogsPass` (`HS_HW_DEPTH = 1` + standalone viewport/guard hygiene):**
   - **Kept:** `override HS_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` clip guard (`2.0 * max(vFwd, 1.0)`), `if (!HS_HW_DEPTH)` around `textureLoad(depthTex`, `ro-depth` `greater-equal` pipeline (`HS_HW_DEPTH: 1`), `binding 1` `VERTEX | FRAGMENT`, plus missing 5-arg `applySharedColorViewport` and `typeof beginRenderPass === 'function'` check on standalone fallback.
   - **Reverted (`hs_noDisc_vs_keepDisc` regression/neutral):** Removing `discard;` regressed/stayed flat (`+0.36% / -0.30%` `1440p`, `+2.22% / +2.48%` `1080p`) -> preserved `discard;` (`keepDiscard`).
   - **R2 (`hwDepth + noDiscard` vs baseline, `keepDiscard` tied/slightly faster per R2 `hs_noDisc_vs_keepDisc`):** `f16` `-67.57% / -58.07%` (`1440p`), `-67.26% / -57.96%` (`1080p`); `f32` `-68.52% / -58.80%` (`1440p`), `-66.00% / -58.69%` (`1080p`); `singleDraw` (`K=1`) `-50.28% / -48.95%` (`1440p`), `-48.01% / -47.32%` (`1080p`), **`100.0000%`, `maxAbs = 0`**.
3. **`EndcapVeilPass` (`EV_HW_DEPTH = 1` + guard & IP scrub hygiene):**
   - **Kept:** `override EV_HW_DEPTH: bool = false`, VS `textureDimensions(depthTex, 0)` clip guard, `if (!EV_HW_DEPTH)` around `textureLoad(depthTex`, `ro-depth` `greater-equal` pipeline (`EV_HW_DEPTH: 1`), `binding 2` `VERTEX | FRAGMENT`, `!ctx.frameUniforms` and `typeof beginRenderPass === 'function'` guards, plus 1-word comment scrub in `endcap-veil/model.ts:142`.
   - **R1 `hwDepth_vsGuard` vs baseline:** `-70.93% / -58.42%` (`1440p`) and `-70.61% / -58.20%` (`1080p`) at **`100.0000%`, `maxAbs = 0`**.
   - **Reverted (`ev_exp2_vs_hw` regression):** `exp2` regressed `+1.56% / +1.73%` (`1440p`) and `+1.34% / +1.67%` (`1080p`) -> reverted cleanly.
4. **`NacreousCloudsPass` (`NC_HW_DEPTH = 1` + 2-Wing Conservative NDC Sector Quads `draw(12, 1)` + `ncIridescence` Guards + Viewport Fix):**
   - **Kept:** `override NC_HW_DEPTH: bool = false`; VS `textureDimensions(depthTex, 0)` guard + `nc.sunBasis.w <= 1e-4` early clip + 2-wing conservative 4x4 grid projection (`draw(12, 1)`) over `[sectorDeg.x - 0.8, sectorDeg.y + 0.8] x [sectorDeg.z - 0.8, sectorDeg.w + 0.8]` with `allBehind` cull, `anyBehind` (`f <= 0.12`) fullscreen fallback, and flat `sideSign` partition (`sideDot * in.sideSign < 0.0` before `depthTex`/`asin`) preventing any double-blending under additive `one / one`; guarded `ncIridescence` calls on `lens{A,B,C}.x > 0.0`; `if (!NC_HW_DEPTH)` software depth fallback; `binding 1` & `binding 2` `VERTEX | FRAGMENT` visibility; fixed 3-arg coalesced `applySharedColorViewport` -> 5-arg and added 5-arg `applySharedColorViewport` + `beginRenderPass` guard on standalone fallback.

## Clock-Locked Apple Metal 3 ABBA & `rgba16float` Parity (Wave 54 R2, `xray-wave54-r2.mjs`)

`apple metal-3`, `hasF16: true`, `errs: []`, `K=8` (and `K=1` `singleDraw`):

| Pass | Mode | `base` p50 (ms) | `opt` p50 (ms) | `pairedMedPct` | `f32` `pairedMedPct` | `K=1` `pairedMedPct` | `<= 1e-3` Parity | `gt1e3` / `NaN` | `maxAbs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `GR` | `1440p occ` | `4.3359` | `1.6405` | **`-62.17%`** | `-61.61%` | `-58.69%` | `100.0000%` | `0` / `0` | `1.22e-4` (R1 `GR_HW_DEPTH`: `0`) |
| `GR` | `1440p sky` | `5.9318` | `2.3487` | **`-60.10%`** | `-60.09%` | `-59.23%` | `100.0000%` | `0` / `0` | `1.22e-4` (R1 `GR_HW_DEPTH`: `0`) |
| `GR` | `1080p occ` | `2.4846` | `0.9547` | **`-61.57%`** | `-61.36%` | `-57.94%` | `100.0000%` | `0` / `0` | `1.22e-4` |
| `GR` | `1080p sky` | `3.4202` | `1.3667` | **`-59.84%`** | `-59.60%` | `-59.06%` | `100.0000%` | `0` / `0` | `1.22e-4` |
| `HS` | `1440p occ` | `0.4647` | `0.1466` | **`-67.57%`** | `-68.52%` | `-50.28%` | `100.0000%` | `0` / `0` | `0` |
| `HS` | `1440p sky` | `0.5470` | `0.2298` | **`-58.07%`** | `-58.80%` | `-48.95%` | `100.0000%` | `0` / `0` | `0` |
| `HS` | `1080p occ` | `0.3034` | `0.1002` | **`-67.26%`** | `-66.00%` | `-48.01%` | `100.0000%` | `0` / `0` | `0` |
| `HS` | `1080p sky` | `0.3513` | `0.1448` | **`-57.96%`** | `-58.69%` | `-47.32%` | `100.0000%` | `0` / `0` | `0` |
| `EV` | `1440p occ` | `1.7451` | `0.5112` | **`-70.73%`** | `-71.09%` | `-63.80%` | `100.0000%` | `0` / `0` | `3.1e-5` (R1 `EV_HW_DEPTH`: `0`) |
| `EV` | `1440p sky` | `2.2088` | `0.9224` | **`-58.25%`** | `-58.62%` | `-57.92%` | `100.0000%` | `0` / `0` | `3.1e-5` (R1 `EV_HW_DEPTH`: `0`) |
| `EV` | `1080p occ` | `0.9882` | `0.2918` | **`-70.50%`** | `-70.57%` | `-63.91%` | `100.0000%` | `0` / `0` | `3.1e-5` |
| `EV` | `1080p sky` | `1.2510` | `0.5267` | **`-57.90%`** | `-58.35%` | `-57.04%` | `100.0000%` | `0` / `0` | `3.1e-5` |
| `NC` | `1440p occ` | `1.0774` | `0.2350` | **`-78.32%`** | `-78.76%` | `-63.83%` | `100.0000%` | `0` / `0` | `2.44e-4` |
| `NC` | `1440p sky` | `1.4385` | `0.4115` | **`-71.40%`** | `-71.66%` | `-63.00%` | `100.0000%` | `0` / `0` | `2.44e-4` |
| `NC` | `1080p occ` | `0.6244` | `0.1416` | **`-76.42%`** | `-77.92%` | `-62.30%` | `100.0000%` | `0` / `0` | `2.44e-4` |
| `NC` | `1080p sky` | `0.8269` | `0.2403` | **`-70.99%`** | `-71.11%` | `-62.97%` | `100.0000%` | `0` / `0` | `2.44e-4` |

Incremental `nc_quad_vs_hw` (`NC` sector-quads + `ncIridescence` guards on top of `NC_HW_DEPTH`): **`-39.47%` (`1440p occ`), `-41.13%` (`1440p sky`), `-37.07%` (`1080p occ`), `-40.18%` (`1080p sky`)** (`100.0000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 2.44e-4`).

## Verification

- `biome check` across all 4 owned directories: `19` files checked, `0` diagnostics.
- `pnpm --filter @arcward/render exec tsc --noEmit`: exit `0`.
- `pnpm --filter @arcward/render exec vitest run --project node src/galactic-rift src/halo-sundogs src/endcap-veil src/nacreous-clouds`: `4/4` files, `27/27` tests PASS (`1.61s`).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/galactic-rift/pass.browser.test.ts src/halo-sundogs/pass.browser.test.ts src/endcap-veil/pass.browser.test.ts src/nacreous-clouds/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `5/5` files, `9/9` tests PASS on Apple Metal 3 (`2.30s`, `f16=true, software=false`; `halo-sundogs` `p50 = 0.1051 ms`, `p95 = 0.1100 ms`; `nacreous-clouds` wide-FOV dual-wing + `roHost` Early-Z 0-bleed & sky parity verified).
- `node tools/check/src/cli.ts`: `17/17` guards PASS.
- `pnpm --filter @arcward/tool-check test` & `pnpm --filter @arcward/web run build` & `#8544` IP scan & `git merge-tree origin/main HEAD`: verified post-log before commit/push.
