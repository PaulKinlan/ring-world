# Wave 57 Metal 3 X-Ray & Pass Hygiene: Reef Jellyfish, Lagoon Turtles, Lagoon Shafts & Brash Ice (`Refs #736`)

- **Tool / Model:** `[antigravity gemini]`
- **Branch:** `antigravity/perf-736-render-jellyfish-turtles-shafts-brash-metal3` (off `origin/main`)
- **Scope (`13` files):**
  - `packages/render/src/reef-jellyfish/{reef-jellyfish.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/lagoon-turtles/{lagoon-turtles.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/lagoon-shafts/{lagoon-shafts.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/brash-ice/{brash-ice.wgsl,pass.ts,pass.test.ts}`
  - `docs/log/2026-12-09-perf-736-render-jellyfish-turtles-shafts-brash-metal3.md`
  - Zero edits to `placement.ts`, `model.ts`, `types.ts`, `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`.

## Summary of Changes

1. **`ReefJellyfishPass` (`packages/render/src/reef-jellyfish/`):**
   - **WGSL (`reef-jellyfish.wgsl`):** Vertex culling (`distFade <= 0.005` -> clip-z `2.0`), wrapped `rjWrapAngle` phases (`pRad`, `simT * 2.1 + pRad`) avoiding precision loss at large `t`, pre-lit `@interpolate(flat)` `litBell`, `litClover`, and `litFil` in `rjvec3` (`f16` when supported, `f32` fallback preserved), domain-gated bell/clover and tentacle blocks in `fsMain`, and replaced `discard;` with `return vec4<f32>(0.0);` under premultiplied `one / one-minus-src-alpha` blending.
   - **Pass hygiene (`pass.ts`):** Narrowed BGL bindings `0` (`frame`) and `1` (`params`) to `SHADER_STAGE_VERTEX`, added pre-allocated `#colorAttachment`/`#depthAttachment`/`#passDesc` for zero per-frame standalone allocation, added `shared?.hasDepth || shared?.hasReadOnlyDepth` coalescing, moved missing `ctx.view`/`ctx.frameUniforms` and non-coalesced `colorView`/`depthView`/`encoder.beginRenderPass` checks ahead of `queue.writeBuffer`, added sync `createRenderPipeline` fallback, and cleared attachment views in nested `try/finally` and `destroy()`.

2. **`LagoonTurtlesPass` (`packages/render/src/lagoon-turtles/`):**
   - **WGSL (`lagoon-turtles.wgsl`):** Vertex culling (`distFade <= 0.005` -> clip-z `2.0`), `ltWrapAngle` pre-wrapped caustic phases in `vsMain`, strict bounding-box gates around carapace (`ax < 0.40, y in (-0.51, 0.45)`), fore-flippers (`ax in (0.20, 0.96), y in (-0.52, 0.40)`), hind-flippers (`ax in (0.04, 0.40), y in (-0.74, -0.30)`), and head/neck (`ax < 0.13, y in (0.32, 0.73)`), scute trig evaluated only inside `shellMask > 0.0` with silhouettes/trig kept `f32` for `>= 99.999%` parity, specialized `ltvec3` (`vec3<f16>` / `vec3<f32>`) shading, and replaced `discard;` with `return vec4<f32>(0.0);`. Preserved `dot(rawRight, rawRight) >= 1e-6` and avoided banned variable names.
   - **Pass hygiene (`pass.ts`):** Extended `buildLagoonTurtlesShaderWgsl` to specialize `ltvec3`, narrowed BGL binding `0` to `SHADER_STAGE_VERTEX`, added pre-allocated `#passDesc`/`#colorAttachment`/`#depthAttachment`, added `hasDepth || hasReadOnlyDepth` coalescing, added pre-`writeBuffer` and sync `createRenderPipeline` guards, and added nested `try/finally` + `destroy()` attachment resets.

3. **`LagoonShaftsPass` (`packages/render/src/lagoon-shafts/`):**
   - **WGSL (`lagoon-shafts.wgsl`):** Vertex culling (`effAlphaScale <= 0.002` -> clip-z `2.0`), pre-wrapped `lsWrapAngle` shimmer/sway phases, VS pre-lit `@interpolate(flat)` `deepAquaLit`, `surfTurqLit`, and `coreHiLit` in `lsvec3`, `lsf16` `fsMain` math with `f32` fallback aliases preserved, and `return vec4<f32>(0.0);` replacing `discard;`.
   - **Pass hygiene (`pass.ts`):** Narrowed BGL binding `1` (`u`) to `GPU_STAGE_VERTEX` and guarded `!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function'` before `queue.writeBuffer`.

4. **`BrashIcePass` (`packages/render/src/brash-ice/`):**
   - **WGSL (`brash-ice.wgsl`):** Vertex culling (`alphaScale <= 0.004` -> clip-z `2.0`), compact 3-attribute `VsOut` avoiding varying bloat, VS precomputed eddy jitter (`jx`, `jy`) and wrapped `biWrapAngle` slush phases, `f32` branchless `facetedPlateDist` + `f32` `slushWave` gated behind `if (dMin > 0.74)` and `if (r2 < 0.9604)`, `bif16`/`bivec3` lighting, and `return vec4<f32>(0.0);` replacing `discard;`. Note: ablation showed moving `facetedPlateDist` to `f16` regressed parity to `99.54% <= 1e-3` and adding 5 nested per-plate branches slowed TBDR execution (`+3.21%` at `t=3500`), whereas lean 3-varying + slush gating yielded `-16.9%..-22.1%` at `>= 99.998%` parity.
   - **Pass hygiene (`pass.ts`):** Guarded `!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function'` before `queue.writeBuffer`.

## Apple Metal 3 Clock-Locked ABBA & Parity Results

Measured on Apple Metal 3 (`hasF16: true`, `gpuErrors: []`, `0` NaNs across all pixels/scenarios, `K=40`, `6` ABBA quads against `origin/main` baseline via `verify-wave57-final.mjs`):

| Pass (Instances) | Scenario | 1440p ABBA (`netMed`, `p10`) | 1440p `rgba16float` Parity | 1080p ABBA (`netMed`, `p10`) | 1080p `rgba16float` Parity |
| --- | --- | --- | --- | --- | --- |
| `ReefJellyfishPass` (`96`) | day (`f16`) | `0.0261->0.0183 ms` (`-35.57%`, `-57.40%`) | `99.9999% <= 1e-3` (`gt=9`, `max=0.00530`) | `0.0046->0.0032 ms` (`-28.05%`, `-23.78%`) | `100.0000% <= 1e-3` (`gt=3`, `max=0.00529`) |
| `ReefJellyfishPass` (`96`) | night (`f16`) | `0.0274->0.0192 ms` (`-31.23%`, `-29.94%`) | `99.9999% <= 1e-3` (`gt=15`, `max=0.00536`) | `0.0210->0.0146 ms` (`-30.39%`, `-27.95%`) | `99.9999% <= 1e-3` (`gt=12`, `max=0.00535`) |
| `ReefJellyfishPass` (`96`) | occ (`f16`) | `0.0248->0.0164 ms` (`-30.75%`, `-33.53%`) | `99.9999% <= 1e-3` (`gt=9`, `max=0.00530`) | `0.0231->0.0140 ms` (`-32.65%`, `-24.13%`) | `100.0000% <= 1e-3` (`gt=3`, `max=0.00529`) |
| `ReefJellyfishPass` (`96`) | `t=3500` (`f16`) | `0.0276->0.0200 ms` (`-33.28%`, `-26.29%`) | `100.0000% <= 1e-3` (`gt=6`, `max=0.00533`) | `0.0171->0.0125 ms` (`-28.36%`, `-22.92%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00049`) |
| `ReefJellyfishPass` (`96`) | pure-`f32` fallback | `0.0269->0.0194 ms` (`-27.77%`, `-25.64%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00006`) | `0.0232->0.0140 ms` (`-33.46%`, `-40.15%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00006`) |
| `LagoonTurtlesPass` (`64`) | open (`f16`) | `0.0308->0.0221 ms` (`-24.27%`, `-22.31%`) | `100.0000% <= 1e-3` (`gt=5`, `max=0.00605`) | `0.0203->0.0156 ms` (`-27.66%`, `-20.18%`) | `99.9999% <= 1e-3` (`gt=7`, `max=0.00122`) |
| `LagoonTurtlesPass` (`64`) | occ (`f16`) | `0.0262->0.0187 ms` (`-25.21%`, `-23.18%`) | `100.0000% <= 1e-3` (`gt=4`, `max=0.00605`) | `0.0171->0.0129 ms` (`-23.76%`, `-23.47%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00098`) |
| `LagoonTurtlesPass` (`64`) | `t=3500` (`f16`) | `0.0315->0.0249 ms` (`-26.18%`, `-28.49%`) | `100.0000% <= 1e-3` (`gt=6`, `max=0.00122`) | `0.0222->0.0167 ms` (`-24.99%`, `-25.16%`) | `100.0000% <= 1e-3` (`gt=2`, `max=0.00122`) |
| `LagoonTurtlesPass` (`64`) | pure-`f32` fallback | `0.0320->0.0257 ms` (`-12.88%`, `-34.04%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00024`) | `0.0218->0.0152 ms` (`-25.62%`, `-20.07%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00012`) |
| `LagoonShaftsPass` (`64`) | open (`f16`) | `0.0452->0.0400 ms` (`-15.73%`, `-15.84%`) | `100.0000% <= 1e-3` (`gt=1`, `max=0.00104`) | `0.0256->0.0213 ms` (`-17.30%`, `-16.15%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00098`) |
| `LagoonShaftsPass` (`64`) | occ (`f16`) | `0.0317->0.0260 ms` (`-14.48%`, `-14.14%`) | `100.0000% <= 1e-3` (`gt=1`, `max=0.00104`) | `0.0246->0.0186 ms` (`-19.67%`, `-17.93%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00098`) |
| `LagoonShaftsPass` (`64`) | `t=3500` (`f16`) | `0.0346->0.0294 ms` (`-11.57%`, `-12.67%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00098`) | `0.0251->0.0211 ms` (`-14.72%`, `-14.49%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00098`) |
| `LagoonShaftsPass` (`64`) | pure-`f32` fallback | `0.0536->0.0460 ms` (`-2.91%`, `-2.93%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00012`) | `0.0255->0.0254 ms` (`+0.48%`, `-2.46%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00006`) |
| `BrashIcePass` (`80`) | open (`f16`) | `0.0657->0.0520 ms` (`-20.09%`, `-21.12%`) | `99.9982% <= 1e-3` (`gt=266`, `max=0.00184`) | `0.0479->0.0369 ms` (`-22.11%`, `-20.79%`) | `99.9982% <= 1e-3` (`gt=146`, `max=0.00180`) |
| `BrashIcePass` (`80`) | occ (`f16`) | `0.0238->0.0187 ms` (`-19.72%`, `-18.62%`) | `99.9996% <= 1e-3` (`gt=62`, `max=0.00171`) | `0.0402->0.0362 ms` (`-11.65%`, `-48.10%`) | `99.9996% <= 1e-3` (`gt=34`, `max=0.00171`) |
| `BrashIcePass` (`80`) | `t=3500` (`f16`) | `0.0698->0.0546 ms` (`-16.85%`, `-20.75%`) | `99.9989% <= 1e-3` (`gt=165`, `max=0.00177`) | `0.0511->0.0437 ms` (`-17.81%`, `-16.59%`) | `99.9986% <= 1e-3` (`gt=118`, `max=0.00181`) |
| `BrashIcePass` (`80`) | pure-`f32` fallback | `0.0659->0.0527 ms` (`-19.66%`, `-19.43%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00024`) | `0.0387->0.0312 ms` (`-18.69%`, `-18.87%`) | `100.0000% <= 1e-3` (`gt=0`, `max=0.00024`) |

## Verification Ledger

- `biome check` across all 8 modified `.ts` files: exit `0`.
- `tsc -p packages/render/tsconfig.json --noEmit`: exit `0`.
- `packages/render` full `--project node`: `275/275` files, `1713/1713` tests passed (`25.34s`).
- Single-file `chromium-isolated --no-file-parallelism` browser tests on Apple Metal 3 (`f16=true`, `sw=false`):
  - `src/reef-jellyfish/pass.browser.test.ts`: `3/3` passed (`p50=0.1117 ms`, `p95=0.2623 ms`, `drawn=96`, `calls=1`).
  - `src/lagoon-turtles/pass.browser.test.ts`: `3/3` passed (`p50=0.1101 ms`, `p95=0.1114 ms`, `drawn=64`, `calls=1`).
  - `src/lagoon-shafts/pass.browser.test.ts`: `2/2` passed (`p50=0.1758 ms`, `p95=0.1806 ms`, `drawn=64`, `calls=1`).
  - `src/brash-ice/pass.browser.test.ts`: `2/2` passed (`p50=0.1523 ms`, `p95=0.1549 ms`, `drawn=80`, `calls=1`).
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` passed.
- `node tools/check/src/cli.ts`: `17/17` passed.
- `apps/web` Vite production build: `2,004` modules transformed (`1.13s`), built cleanly.
