# Session Log: Phase-4 Apple Metal 3 Early-Z & VS `depthTex` Optimization (`LunarMoonbowPass`, `TangentHaloPass`, `CirrusWispsPass`, `ParhelicCirclePass`)

- **Tool / Model:** `antigravity` (`gemini-flash-next`, swarm worker `render-taa`, task `#9383`, Refs `#736`, `#2280`)
- **Date:** 2026-12-09
- **Base:** `origin/main` @ `4cfe1211` (verified `git merge-tree --write-tree origin/main HEAD` exit `0` against `7e30ef12`)
- **Branch:** `antigravity/perf-736-render-moonbow-tangent-cirrus-parhelic-metal3`

## Summary of Findings & Engineering Changes

All four passes were evaluated on Apple Metal 3 (`hasF16: true`, `hasTs: true`, `errs: []`) via single-submit clock-warmed ABBA (`[A, B, B, A] x 8`, `K = 8` draws/pass and real single draw `K = 1`) and `rgba16float` pixel readback parity across `2560x1440` (`high`) and `1920x1080` (`low`) against the exact unmodified `origin/main` WGSL baseline (conservative coalesced `depthCompare: 'always'` in-pass baseline; live worktree code unmodified in `verify-wave55-final.mjs`):

### Root Cause on Apple Metal 3 (`ro-depth` Scheduling Hazard + Fragment `depthTex` Gate)
- **Diagnostic (`hwNoVs` ablation):** Enabling hardware reversed-Z `depthCompare: 'greater-equal'` on the coalesced `ro-depth` pipeline **without** reading `depthTex` inside `@vertex` (`hwNoVs` `1440p` pairedMed: `lunar-moonbow +0.83%/-0.06%/0.00%`, `tangent-halo +0.26%/-0.70%`, `cirrus-wisps -1.28%/-0.03%`, `parhelic-circle -0.85%/-0.13%`) failed to unlock Metal 3 Early-Z scheduling gains because Metal 3 schedules depth-test elimination cleanly only when the vertex shader references the bound `depthTex`.
- **Unified Metal 3 Solution:** Bind `depthTex` (`binding 1` on `lunar-moonbow`/`parhelic-circle`, `binding 2` on `tangent-halo`/`cirrus-wisps`) with `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` (`0x3`), sample `let depthDims = textureDimensions(depthTex, 0); let depthTexMissing = (depthDims.x | depthDims.y) == 0u;` in `@vertex`, emit non-DCE `select(<z>, 2.0, depthTexMissing)` on `out.pos.z` (`depthTexMissing` gracefully culls via clip-space `z > 1.0` if unbound), compile a dedicated sequential `ro-depth` pipeline (`SCENE_DEPTH_FORMAT`, `depthWriteEnabled: false`, `depthCompare: 'greater-equal'`, `#initToken !== token` cancellation checks), and guard standalone `beginRenderPass` with `typeof ctx.encoder.beginRenderPass === 'function'`.

### 1. `LunarMoonbowPass` (`packages/render/src/lunar-moonbow/`) — **KEPT (`-57.81%..-66.44%` @ `100.0000%` `gt1e3 = 0, maxAbs = 0`)**
- `lunar-moonbow.wgsl`: `vs()` computes `minCosView = max(0.15, inverseSqrt(1.0 + lm.camRight.w^2 + lm.camFwd.w^2))` and conservative `zCutoff = select(1.0, clamp((lm.camUp.w * 1.002) / (lm.params0.z * minCosView), 0.0, 1.0), lm.params0.z > 0.0)` alongside `depthTexMissing`, outputting `out.pos = vec4<f32>(ndc, select(zCutoff, 2.0, depthTexMissing), 1.0)`. Kept `linearDist <= minDist` inside `fs()` (distinguishes `0.0002` distant mist from closer moonbow arch). Rejected `lm_exp2` (`+0.2%..+0.6%` slower).
- `lunar-moonbow/pass.ts`: updated `binding 1` visibility to `VERTEX | FRAGMENT` and added sequential `ro-depth` pipeline (`greater-equal`, `depthWriteEnabled: false`) + standalone `beginRenderPass` guard.
- **Measured Live Worktree vs `origin/main` (`K = 8` / `K = 1`):**
  - `f16` (`K = 8`): `1440p` `occ -66.44%` (`p50A=1.5155 ms`, `litPx=712,682`), `mist -66.34%` (`p50A=1.5503 ms`, `litPx=705,755`), `sky -58.18%` (`p50A=2.1716 ms`, `litPx=1,424,449`); `1080p` `occ -65.96%` (`p50A=1.1861 ms`, `litPx=400,893`), `mist -65.67%` (`p50A=1.2177 ms`, `litPx=396,985`), `sky -57.81%` (`p50A=1.6611 ms`, `litPx=801,269`).
  - `pure-f32` (`K = 8`): `1440p` `-66.14% / -66.06% / -58.21%`; `1080p` `-66.16% / -65.90% / -57.97%`.
  - Real `K = 1` single draw (`f16`): `1440p` `-60.38%` (`0.6747 ms` base), `-60.48%` (`1.0795 ms`), `-57.85%` (`0.9602 ms`); `1080p` `-60.43%` (`0.6138 ms`), `-60.37%` (`0.6238 ms`), `-57.13%` (`0.7953 ms`).
  - `depthless` (`K = 8`): `+0.03% / -0.06% / +0.05%` (`1440p`), `+0.11% / 0.00% / +0.05%` (`1080p`) — zero regression.
  - All `24` `lunar-moonbow` parity checks: **`100.0000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`**.

### 2. `TangentHaloPass` (`packages/render/src/tangent-halo/`) — **KEPT (`-59.89%..-66.37%` @ `100.0000%` `gt1e3 = 0, maxAbs = 0`)**
- `tangent-halo.wgsl`: added `override TH_HW_DEPTH: bool = false;`, VS `textureDimensions(depthTex, 0)` + `select(0.0, 2.0, depthTexMissing)`, and gated FS `textureLoad(depthTex)` inside `if (!TH_HW_DEPTH)` while retaining solar-cone and Option B window-mask early-outs before depth load on `depthless` fallback. Rejected `th_cone` (`+0.5%..+33%` vs VS guard).
- `tangent-halo/pass.ts`: `binding 2` visibility `VERTEX | FRAGMENT`, sequential `depthless` + `ro-depth` (`greater-equal`, `fragment.constants: { TH_HW_DEPTH: 1 }`), standalone `beginRenderPass` guard.
- **Measured Live Worktree vs `origin/main` (`K = 8` / `K = 1`):**
  - `f16` (`K = 8`): `1440p` `occ -66.20%` (`p50A=1.9330 ms`, `litPx=242,037`), `sky -60.49%` (`p50A=2.4398 ms`, `litPx=483,743`); `1080p` `occ -66.36%` (`p50A=1.2371 ms`, `litPx=136,140`), `sky -60.29%` (`p50A=1.3871 ms`, `litPx=272,072`).
  - `pure-f32` (`K = 8`): `1440p` `-66.37% / -60.58%`; `1080p` `-66.15% / -60.51%`.
  - Real `K = 1` single draw (`f16`): `1440p` `-61.47%` (`1.0799 ms`), `-60.41%` (`1.1783 ms`); `1080p` `-60.26%` (`0.2313 ms`), `-59.89%` (`0.8586 ms`).
  - `depthless` (`K = 8`): `+0.33% / +0.02%` (`1440p`), `0.00% / +0.02%` (`1080p`). All `16` parity checks: **`100.0000%`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`**.

### 3. `CirrusWispsPass` (`packages/render/src/cirrus-wisps/`) — **KEPT (`-59.13%..-63.02%` @ `100.0000%` `gt1e3 = 0, maxAbs = 0`)**
- `cirrus-wisps.wgsl`: added `override CW_HW_DEPTH: bool = false;`, VS `textureDimensions(depthTex, 0)` + `select(0.0, 2.0, depthTexMissing)`, and gated FS `textureLoad(depthTex)` inside `if (!CW_HW_DEPTH)`. Rejected `cw_horiz` (`-2.9%` occ / `-4.7%` sky, sub-5%).
- `cirrus-wisps/pass.ts`: `binding 2` visibility `VERTEX | FRAGMENT`, sequential `depthless` + `ro-depth` (`greater-equal`, `fragment.constants: { CW_HW_DEPTH: 1 }`), standalone `beginRenderPass` guard.
- **Measured Live Worktree vs `origin/main` (`K = 8` / `K = 1`):**
  - `f16` (`K = 8`): `1440p` `occ -63.02%` (`p50A=2.7518 ms`, `litPx=697,922`), `sky -59.87%` (`p50A=4.8462 ms`, `litPx=1,589,730`); `1080p` `occ -62.50%` (`p50A=1.9318 ms`, `litPx=392,617`), `sky -59.72%` (`p50A=2.7113 ms`, `litPx=894,263`).
  - `pure-f32` (`K = 8`): `1440p` `-62.73% / -59.42%`; `1080p` `-62.78% / -59.76%`.
  - Real `K = 1` single draw (`f16`): `1440p` `-59.63%` (`0.5591 ms`), `-59.18%` (`0.9295 ms`); `1080p` `-59.82%` (`0.9889 ms`), `-59.13%` (`0.9978 ms`).
  - `depthless` (`K = 8`): `+0.05% / 0.00%` (`1440p`), `+0.41% / 0.00%` (`1080p`). All `16` parity checks: **`100.0000%`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`**.

### 4. `ParhelicCirclePass` (`packages/render/src/parhelic-circle/`) — **KEPT (`-50.95%..-64.07%` @ `100.0000%` `gt1e3 = 0, maxAbs = 0`)**
- `parhelic-circle.wgsl`: added `override PC_HW_DEPTH: bool = false;`, VS `textureDimensions(depthTex, 0)` + `select(0.0, 2.0, depthTexMissing)`, and gated FS `textureLoad(depthTex)` inside `if (!PC_HW_DEPTH)` while retaining elevation-band early-out (`absDz > bandHalf`) before depth load on `depthless` fallback.
- `parhelic-circle/pass.ts`: `binding 1` visibility `VERTEX | FRAGMENT`, sequential `depthless` + `ro-depth` (`greater-equal`, `fragment.constants: { PC_HW_DEPTH: 1 }`), standalone `beginRenderPass` guard.
- **Measured Live Worktree vs `origin/main` (`K = 8` / `K = 1`):**
  - `f16` (`K = 8`): `1440p` `occ -64.07%` (`p50A=0.7557 ms`, `litPx=332,850`), `sky -58.11%` (`p50A=1.0080 ms`, `litPx=665,871`); `1080p` `occ -64.03%` (`p50A=1.2894 ms`, `litPx=187,217`), `sky -58.60%` (`p50A=1.1772 ms`, `litPx=374,518`).
  - `pure-f32` (`K = 8`): `1440p` `-63.94% / -58.32%`; `1080p` `-63.81% / -58.39%`.
  - Real `K = 1` single draw (`f16`): `1440p` `-52.27%` (`0.5440 ms`), `-53.76%` (`0.6140 ms`); `1080p` `-50.95%` (`0.3005 ms`), `-53.22%` (`0.3371 ms`).
  - `depthless` (`K = 8`): `-0.06% / +0.05%` (`1440p`), `+0.22% / +0.04%` (`1080p`). All `16` parity checks: **`100.0000%`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`**.

*(Measurement note: in `verify-wave55-final-mod.js`, `p10B`/`p50B` summary fields accidentally read `aArr`; `pairedMedPct` was computed directly on paired `bArr[i]` vs `aArr[i]` across all 8 ABBA pairs and matches all R1/R2 parity and speedup figures above.)*

### Unit & Browser Test Coverage Added
- **Node unit tests (`pass.test.ts` x 4):** verified `VERTEX | FRAGMENT` (`0x3`) `depthTex` BGL visibility, sequential `depthless` + `ro-depth` (`greater-equal`, `depthWriteEnabled: false`, `SCENE_DEPTH_FORMAT`) pipelines, `override *_HW_DEPTH: bool = false` + `1` override constant (`TH`/`CW`/`PC`), and `resolveSharedColorPipeline` routing (and fixed `makeFakeContext` `hasDepth` flag for `'readonly-depth'` in `parhelic-circle/pass.test.ts` so unit mocks match WebGPU `ColorPassCoalescer`).
- **Real WebGPU browser tests (`pass.browser.test.ts` x 4):** added `depth = 0.0002` distant-mist `ro-depth` coalescing test in `lunar-moonbow` (`lastCoalesced === true, lit > 80`) and `wrapRoDepth` `depthReadOnly: true` sky (`lit`/`sum`) + foreground occluder (`0.25 -> 0`) tests in `tangent-halo`, `cirrus-wisps`, and `parhelic-circle` (with WebGPU validation error scopes).

## Verification

- `pnpm exec biome check packages/render/src/lunar-moonbow packages/render/src/tangent-halo packages/render/src/cirrus-wisps packages/render/src/parhelic-circle` (`0` errors, `0` warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit` (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/lunar-moonbow src/tangent-halo src/cirrus-wisps src/parhelic-circle` (`4/4` files, `26/26` tests PASS)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/lunar-moonbow/pass.browser.test.ts src/tangent-halo/pass.browser.test.ts src/cirrus-wisps/pass.browser.test.ts src/parhelic-circle/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (`5/5` files, `10/10` tests PASS in `4.24s`; `f16=true`, `software=false`, `0` validation errors)
- `pnpm --filter @arcward/web run build` (`1,879` modules PASS in `987ms`)
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/tool-check test`: `0` failures in any Wave 55 file (`14` pre-existing repo baseline errors strictly outside scope in `upper-sprites/pass.ts`, flight `tools-dock.ts`, and `soaring-hud/boot.ts`; `@arcward/tool-check` `8/10` files `66/68` tests PASS with `wgsl` & `test-hygiene` clean)
- `#8544` IP scan across all 4 directories + log: `0` hits
- `git merge-tree --write-tree origin/main HEAD`: exit `0`
