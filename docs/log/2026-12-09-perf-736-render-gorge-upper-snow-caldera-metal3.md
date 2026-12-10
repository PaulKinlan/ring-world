# Session Log: Metal 3 X-Ray Optimization of `gorge-spraybows`, `upper-sprites`, `snow-squalls`, and `caldera-glow`

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`render-sky`, Gemini Flash-Next)
- **Branch:** `antigravity/perf-736-render-gorge-upper-snow-caldera-metal3`
- **Issue:** `#736`

## Summary

Profiled and optimized four Phase-4 `@arcward/render` passes on real Apple Metal 3 hardware (`metal-3`, `shader-f16: true`) across `2560x1440` (`1440p`) and `1920x1080` (`1080p`) using interleaved quad-ABBA (`[A,B,B,A] x 6`, `K = 24`) GPU timestamp queries and full-frame `rgba16float` numerical parity verification:

1. **`UpperSpritesPass` (`packages/render/src/upper-sprites/`):** **Kept (`-9.59%` to `-35.58%`, `100.0000% <= 1e-3 gt=0`)**
   - Added `override US_HW_DEPTH: bool = false;` to `upper-sprites.wgsl` and wired `UpperSpritesPass.init` to compile `depthless` (`constants: { US_HW_DEPTH: 0 }`) and `readOnlyDepth` (`constants: { US_HW_DEPTH: 1 }`, `depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'greater-equal' }`) sequentially with `#initToken` / `#destroyed` cancellation checks after each `await`, widening BGL binding 2 (`depthTex`) visibility to `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT`.
   - Kept `textureDimensions(depthTex, 0)` live in `vs_main` (`hwZ = select(1e-6, 2.0, (depthDims.x | depthDims.y) == 0u)`) so open sky (`sceneDepth <= 1e-6`) passes `greater-equal` while foreground terrain (`sceneDepth > 1e-6`) is culled by HW Early-Z before `fs_main`, gating the software `textureLoad(depthTex, pix, 0)` path behind `if (!US_HW_DEPTH)`.
   - Replaced fullscreen `draw(3, 1)` with a conservative vertical elevation quad (`draw(6, 1)`) solving exact NDC `[ndcYLo, ndcYHi]` bounds (`us_ndc_y_for_z`) for `[minRayZ, maxRayZ]` (`[0.04, 0.78]` under O'Neill Option B) when `abs(us.camRight.z) <= 1e-4 && us.camUp.z > 0.02`, keeping zero extra `VsOut` varyings (an R1/R3 ablation proved both extra flat `VsOut` varyings and nested sector branches regressed `open` framing on Metal 3).
   - Reordered Option B's `ray.z < 0.04 || ray.z > 0.78` check ahead of `us_oneill_window_mask(ray)`.
   - Upgraded `pass.ts` coalesced and standalone `applySharedColorViewport(...)` calls from 3-arg to 5-arg `(encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` and added `!isCoalesced` `beginRenderPass` / `ctx.frameUniforms` guards plus nested `try/finally` attachment view cleanup.

2. **`GorgeSpraybowsPass` (`packages/render/src/gorge-spraybows/`):** **Kept (`-11.68%` to `-25.70%`, `100.0000% <= 1e-3 gt=0`)**
   - Added early vertex culling (`effAlphaScale <= 0.002` -> clip `z = 2.0`), hoisted invariant solar attenuation, wrapped shimmer phases (`gsWrapTau`), and pre-shaded `mistStar` / `starBright` into flat vertex outputs.
   - Replaced `discard;` with `return vec4<f32>(0.0);` (identity under premultiplied `one` / `one-minus-src-alpha`), added layered early fragment exits (`envScale <= 0.002`, `r2 >= 0.7744` before `sqrt`, `shapeMax * envScale <= 0.002`, `alpha <= 0.002`), skipped `pastelSpectrum6` when `bowProfile <= 0.0`, and moved `pastelSpectrum6` + color compositing to `gsf16` / `gsvec3` while preserving `f32` arc smoothsteps and shimmer trig for exact `100.0000% <= 1e-3` parity (`gt = 0`).
   - Verified zero per-frame allocations in `pass.ts` and guarded non-coalesced `typeof ctx.encoder?.beginRenderPass === 'function'` before GPU buffer writes.

3. **`CalderaGlowPass` (`packages/render/src/caldera-glow/`):** **Kept (`-6.53%` to `-22.75%`, `>= 99.9995% <= 1e-3`)**
   - Added early vertex culling (`heatVis <= 0.002`), hoisted `gain = cg.glowParams.x * heatVis * breath`, pre-wrapped `driftPhase` and `ripplePhase` (`cgWrap`) in `vs`, reduced `VOut` to `uv: cgvec2` + `ventData: cgvec4`, and converted branchless fragment trig and `exp2(-... * CG_LOG2E)` falloffs to `cgf16` (R1 ablation showed branchless `cgf16` outperformed fragment bounding branches `-18.3%..-23.7%` vs `-8.6%..-12.6%`).
   - Added `!isCoalesced` `typeof ctx.encoder?.beginRenderPass === 'function'` guard before standalone buffer writes in `pass.ts`.

4. **`SnowSquallsPass` (`packages/render/src/snow-squalls/`):** **WGSL Left Untouched (Pareto)**
   - R1/R2/R3 Metal 3 ablations showed high-frequency `f16` streak/glint trig dropped `rgba16float` parity below `99.99%` (`98.93%..99.84%`), while safe `f32`-trig + VS phase/cull yielded only `-2.91%` to `-3.17%` (`< 5%` threshold). Left `snow-squalls.wgsl` untouched (`0` shader churn) and added only the uniform `!isCoalesced` `beginRenderPass` guard in `pass.ts`.

## Live-Worktree Metal 3 ABBA vs `origin/main` (`K = 24`, `hasF16: true`, `gpuErrors: []`)

| Resolution | Pass / Case | Instances | Lit % | Net Median Delta | p10 Delta | `rgba16float` Parity (`0` NaNs) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `1440p` | `US_open_f16` | 1 | 5.83% | `-12.20%` (`0.0991->0.0870 ms`) | `-12.30%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1440p` | `US_horiz_f16` | 1 | 52.83% | `-27.11%` (`0.0753->0.0549 ms`) | `-27.34%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1440p` | `US_occ55_f16` | 1 | 58.55% | `-35.58%` (`0.0762->0.0491 ms`) | `-36.08%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1440p` | `US_optb_f16` | 1 | 57.57% | `-28.22%` (`0.1796->0.1290 ms`) | `-28.41%` | `100.0000% <=1e-3 gt=0 max=0.00018` |
| `1440p` | `US_dless_f16` | 1 | 58.55% | `-16.59%` (`0.0764->0.0637 ms`) | `-16.60%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1440p` | `US_horiz_f32` | 1 | 52.83% | `-26.65%` (`0.0775->0.0568 ms`) | `-26.75%` | `100.0000% <=1e-3 gt=0 max=0.00012` |
| `1080p` | `US_open_f16` | 1 | 5.83% | `-9.59%` (`0.0562->0.0507 ms`) | `-10.30%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `US_horiz_f16` | 1 | 52.83% | `-21.80%` (`0.0428->0.0336 ms`) | `-22.22%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `US_occ55_f16` | 1 | 58.55% | `-31.90%` (`0.0434->0.0294 ms`) | `-32.77%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `US_optb_f16` | 1 | 57.57% | `-26.63%` (`0.1016->0.0744 ms`) | `-26.77%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `US_dless_f16` | 1 | 58.55% | `-14.07%` (`0.0434->0.0371 ms`) | `-14.95%` | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `US_horiz_f32` | 1 | 52.83% | `-21.13%` (`0.0440->0.0346 ms`) | `-23.59%` | `100.0000% <=1e-3 gt=0 max=0.00012` |
| `1440p` | `GS_open_f16` | 48 | 17.49% | `-21.73%` (`0.0611->0.0477 ms`) | `-23.73%` | `100.0000% <=1e-3 gt=0 max=0.00068` |
| `1440p` | `GS_occ_f16` | 48 | 52.90% | `-25.70%` (`0.0393->0.0294 ms`) | `-26.07%` | `100.0000% <=1e-3 gt=0 max=0.00068` |
| `1440p` | `GS_t3500_f16` | 48 | 17.47% | `-21.99%` (`0.0603->0.0473 ms`) | `-22.02%` | `100.0000% <=1e-3 gt=0 max=0.00068` |
| `1440p` | `GS_open_f32` | 48 | 17.49% | `-11.68%` (`0.0609->0.0538 ms`) | `-11.10%` | `100.0000% <=1e-3 gt=0 max=0.00012` |
| `1080p` | `GS_open_f16` | 48 | 17.49% | `-21.11%` (`0.0353->0.0276 ms`) | `-23.17%` | `100.0000% <=1e-3 gt=0 max=0.00043` |
| `1080p` | `GS_occ_f16` | 48 | 52.90% | `-23.96%` (`0.0411->0.0311 ms`) | `-25.00%` | `100.0000% <=1e-3 gt=0 max=0.00037` |
| `1080p` | `GS_t3500_f16` | 48 | 17.47% | `-19.72%` (`0.0478->0.0399 ms`) | `-21.35%` | `100.0000% <=1e-3 gt=0 max=0.00068` |
| `1080p` | `GS_open_f32` | 48 | 17.49% | `-11.83%` (`0.0432->0.0382 ms`) | `-10.81%` | `100.0000% <=1e-3 gt=0 max=0.00012` |
| `1440p` | `CG_open_f16` | 64 | 4.05% | `-22.75%` (`0.0075->0.0058 ms`) | `-22.31%` | `99.9997% <=1e-3 gt=48 max=0.00146` |
| `1440p` | `CG_occ_f16` | 64 | 46.43% | `-17.23%` (`0.0207->0.0170 ms`) | `-14.49%` | `100.0000% <=1e-3 gt=3 max=0.00122` |
| `1440p` | `CG_t3500_f16` | 64 | 4.23% | `-20.30%` (R2: `-23.59%`, `0.0084->0.0064 ms`) | `-25.32%` | `99.9998% <=1e-3 gt=25 max=0.00146` |
| `1440p` | `CG_open_f32` | 64 | 4.05% | `-8.31%` (R2: `-9.54%`, `0.0401->0.0373 ms`) | `+10.80%` (R2: `-10.87%`) | `100.0000% <=1e-3 gt=0 max=0.00024` |
| `1080p` | `CG_open_f16` | 64 | 4.05% | `-19.03%` (`0.0066->0.0053 ms`) | `-26.44%` | `99.9995% <=1e-3 gt=42 max=0.00146` |
| `1080p` | `CG_occ_f16` | 64 | 46.43% | `-16.17%` (`0.0128->0.0108 ms`) | `-15.98%` | `100.0000% <=1e-3 gt=1 max=0.00122` |
| `1080p` | `CG_t3500_f16` | 64 | 4.23% | `-22.23%` (`0.0256->0.0201 ms`) | `-15.54%` | `99.9999% <=1e-3 gt=10 max=0.00122` |
| `1080p` | `CG_open_f32` | 64 | 4.05% | `-6.53%` (R2: `-9.75%`, `0.0255->0.0230 ms`) | `-9.17%` | `100.0000% <=1e-3 gt=0 max=0.00024` |

## Verification

- `pnpm exec biome check` across touched TS files: 0 issues
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `pnpm --filter @arcward/render exec vitest run --project node src/upper-sprites src/gorge-spraybows src/caldera-glow src/snow-squalls`: `4/4` files (`21/21` tests) PASS
- Single-file `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism`:
  - `src/upper-sprites/pass.browser.test.ts`: `2/2` PASS (`ms=6.7000 norm=6.7000 f16=true software=false`)
  - `src/gorge-spraybows/pass.browser.test.ts`: `2/2` PASS (`f16=true, sw=false, drawn=48, calls=1: p50 = 0.2261 ms, p95 = 0.2341 ms`)
  - `src/caldera-glow/pass.browser.test.ts`: `3/3` PASS (`f16=true, coalesced=true, vents=64, cacheHit=true, probes=0: raw=0.0294 ms/frame`)
  - `src/snow-squalls/pass.browser.test.ts`: `3/3` PASS (`f16=true, coalesced=true, squalls=64, cacheHit=true, probes=0: raw=0.0297 ms/frame`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS
- `node tools/check/src/cli.ts`: `17/17` PASS
- `pnpm --filter @arcward/web run build`: PASS (`1,895` modules, `998ms`)
