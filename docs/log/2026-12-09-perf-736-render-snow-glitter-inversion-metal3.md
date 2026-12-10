# 2026-12-09 — Apple Metal 3 Pass Optimization & Hygiene: `snow-squalls`, `subsun-glitter`, `sun-glitter`, `valley-inversion` (`Refs #736, #2280`)

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/perf-736-render-snow-glitter-inversion-metal3` (rebased onto `origin/main` `2ecf8cf4ada3e179e6144273a276b71bbdb25e15` incl. `#3654` `snow-squalls/pass.ts` guard)
**Adapter:** Apple Metal 3 (`vendor: "apple"`, `arch: "metal-3"`, `hasF16: true`, `hasTS: true`, `useSwift: false`, serialized `[gpu-lock]` FIFO, `--enable-dawn-features=disable_timestamp_query_quantization`), plus headless SwiftShader (`arch: "swiftshader"`, `hasF16: false`) parity preflight.

## Scope & Summary

Strictly scoped to (`9` files):
- `packages/render/src/snow-squalls/pass.test.ts` (`0` edits to `snow-squalls.wgsl` or `snow-squalls/pass.ts` — `#3654` merged its pre-`writeBuffer` guard onto `origin/main`)
- `packages/render/src/subsun-glitter/{subsun-glitter.wgsl,pass.ts,pass.test.ts}` (`subTightTri` verified `>= 5%` win + `100.0000%` parity in both `f16` & `f32`)
- `packages/render/src/sun-glitter/{pass.ts,pass.test.ts}` (`0` edits to `sun-glitter.wgsl` — Pareto-optimal `< 5%` / `f16` `exp` parity fail)
- `packages/render/src/valley-inversion/{pass.ts,pass.test.ts}` (`0` edits to `valley-inversion.wgsl` — Pareto-optimal `< 5%` headroom)
- `docs/log/2026-12-09-perf-736-render-snow-glitter-inversion-metal3.md`

---

## Real Apple Metal 3 Ablation Findings (`[A, B, B, A]` Warmup + `A_dup` Noise Gate)

All rounds ran clock-locked single-submit `[A, B, B, A]` timestamped passes at both `2560x1440` and `1920x1080` (`K=4` multi-draw pass + `K=1` single-draw pass, `10` ABBA rounds), preceded by `--dry` & `--swift` (`100%` parity) preflights (`gpuErrors: []` throughout). Parity metric is `rgba16float` (`<= 1e-3` tolerance, `0` NaNs).

### 1. `subsun-glitter.wgsl` — **Optimized (`subTightTri` kept)**
- **Root bottlenecks found:**
  1. Unconditional fullscreen triangle (`3` vertices covering `100%` of viewport) ran fragment `normalize(rawRay)`, `normalize(sg.subsun.xyz)`, horizontal `sideDir`/`vertDir` basis `cross`+`normalize`, and `5` `discard;` statements across sky/off-cone pixels.
  2. `subsunCore` (`1.0 / (1 + coreR2 * (1 + coreR2 * 0.85))`) and `mirrorPillar` ran in `f32` despite having natural `f16` dynamic range once `coreR2`/`pilAz2` are clamped (`<= 200.0`).
- **Why viewport-NDC reconstruction mattered:** Bounding the triangle shrinks `[minX..maxX]`, which slightly shifts interpolated `uv` by 1 ULP and flips `floor(dAzim * 145.0)` cells in `sgCrystalHash`. Reconstructing NDC directly from pixel center `in.pos.xy` via `frame.viewport.zw` keeps `100.0000%` parity while staying TAA dynamic-res safe.
- **Changes kept in `packages/render/src/subsun-glitter/subsun-glitter.wgsl`:**
  - `VsOut` drops unused `@location(0) uv` and passes `@interpolate(flat) subDir`, `sideDir`, `vertDir` computed once per vertex (3 vertices).
  - `vsMain` computes a conservative 16-gon screen-space bounding box (`cosOuter = 0.830`, `sinOuter = 0.558`) enclosing the `cosSub >= 0.84` cone whenever `zCenter > 0.08` and all 16 rim points satisfy `zf > 0.05`, collapsing offscreen triangles cleanly (`vec4<f32>(2.0, 2.0, 0.0, 1.0)`).
  - `fsMain` reconstructs `ndcX/ndcY` from `in.pos.xy * (frame.viewport.zw * 2.0)`, applies algebraic `dot`/`d2` horizon & cone early-outs before `inverseSqrt(d2)`, replaces all `5` `discard;` exits with `return vec4<f32>(0.0)` for Metal 3 TBDR HSR efficiency, removes redundant basis normalization, and moves `subsunCore`/`mirrorPillar` reciprocal-polynomial ALU to `sgf16` (preserving `f32` `alias sgf16 = f32` fallback and keeping all 8 numeric-literal `smoothstep(lo, hi, ...)` invariants).
- **Measurements (LIVE `subsun-glitter.wgsl` vs `origin/main`, `verify-sgi-live.mjs` on Metal 3, `gpuErrors: []`):**
  - **O’Neill Option B flight (`f16`):** `2560x1440` `2.1350 -> 1.6978 ms` (**`-20.48%` `k4`**, `-21.50%` `k1`); `1920x1080` `1.5694 -> 1.0871 ms` (**`-30.73%` `k4`**, `-20.22%` `k1`); `parity = 100.0000%`, `maxAbs = 0.000977`, `nans = 0`.
  - **Open-ring flight (`f16`):** `2560x1440` `1.5469 -> 1.3142 ms` (**`-15.04%` `k4`**, `-10.05%` `k1`); `1920x1080` `0.3848 -> 0.3445 ms` (**`-10.48%` `k1`**, R3 `-6.88%` `k4`); `parity = 100.0000%`, `maxAbs = 0.000977`, `nans = 0` (`A_dup` noise gate `noise_f16`: `-0.07%` `1440p` / `+0.20%` `1080p`).
  - **Looking down at subsun (`f16`):** `2560x1440` `2.8113 -> 2.6794 ms` (`-4.69%` `k4`, `-7.25%` `k1`); `parity = 100.0000%`, `maxAbs = 0.000977`, `nans = 0`.
  - **Pure-`f32` fallback on Metal 3 & SwiftShader:** Metal 3 `100.0000%` parity (`maxAbs = 0.000488`, `nans = 0`, `oneill_f32` `-22.11%` `1440p` / `-32.97%` `1080p`, `down_f32` `-9.37%` / `-10.78%`, `flight_f32` `-13.48%` `k4` `1440p` / `-12.04%` `k1` `1080p`); SwiftShader `320x180` `100.0000%` parity (`maxAbs = 0.000244`, `gt1 = 0`, `nans = 0`).
  - **Browser timestamp check (`src/subsun-glitter/pass.browser.test.ts`, `1080p high`):** `p50 = 0.3885 ms`, `p95 = 0.4011 ms` (`f16=true, sw=false`).

### 2. Pareto-Optimal Baseline Shaders (`0` `.wgsl` edits kept)
- **`snow-squalls.wgsl` (`0` `.wgsl` edits):** Baseline already returns early on `env <= 0.002` before procedural noise/trig. R2 ABBA vs `sq_noise` (`+3.29%` `1440p` / `+1.17%` `1080p`): `sq_f16Alu` was `+2.15%` `1440p` (`-2.07%` `k1`) / `+4.10%` `1080p` (`99.9986%` parity); `sq_vecTrig` (`-4.62%` / `-3.70%`) broke parity (`99.633%`, `gt1 = 54,121` at `1440p` and `99.6323%`, `gt1 = 30,496` at `1080p`) because Apple SFU `sin`/`cos` is already faster and more accurate than quintic polynomials. Browser warm encode (`src/snow-squalls/pass.browser.test.ts`, `1080p high`): `0.0325 ms/frame` (`f16=true, coalesced=true, squalls=64`).
- **`sun-glitter.wgsl` (`0` `.wgsl` edits):**
  - R2 `sun_coneCull` (`sqrt` cone check before wave slope) regressed `+3.62%` `1440p` / `+2.82%` `1080p`; R2 `sun_vecTrigExp2` regressed `+3.99%` `1440p` / `+0.86%` `1080p`.
  - R3 `sun_f16Shade` (`f16` `omv`/`halfVec`/`ndoth`/`exp` slope shading) both failed parity (`98.8287%` `1440p` / `98.8331%` `1080p`, `maxAbs = 0.101563`, `exp(-diff * 310.0)` quantization) and did not gain (`-0.69%` `1440p` / `+3.73%` `1080p`). Browser warm CPU frame (`src/sun-glitter/pass.browser.test.ts`, `1080p high`): `0.080 ms` (`f16=true, patches=112, sw=false`).
- **`valley-inversion.wgsl` (`0` `.wgsl` edits):**
  - R2 `vi_opt` (no-discard + quintic trig + `f16`) moved only `+3.10%` `1440p` / `-3.56%` `1080p` (`99.9990%`, `maxAbs = 0.006073–0.007355`).
  - R3 `vi_noDisc` (replacing 2 `discard;` with `return vec4<f32>(0.0)`, `100%` bit-exact) gained `< 5%`: `-1.42%` `1440p` (`-1.41%` `k1`) / `-1.71%` `1080p` (`-0.68%` `k1`). Browser timestamp check (`src/valley-inversion/pass.browser.test.ts`, `1080p high`): `p50 = 0.2237 ms`, `p95 = 0.2237 ms` (`f16=true, sw=false, drawn=17`).

---

## Pass Lifecycle & Pre-`writeBuffer` Hygiene + Regression Tests

- `packages/render/src/snow-squalls/pass.test.ts`: Added pre-`writeBuffer` standalone guard regression test verifying `#3654`'s merged guard (`0` edits to `snow-squalls/pass.ts` against `origin/main` `2ecf8cf4a`).
- `packages/render/src/subsun-glitter/pass.ts` + `pass.test.ts`: Resolved `sharedPipe` before packing/uploading uniforms and checked `(!sharedPipe && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))` before `packSubsunGlitterInto`/`writeBuffer`; added WGSL assertions verifying zero `discard;`, `@interpolate(flat) subDir`, `frame.viewport.z`, and missing standalone `colorView` `writeBuffer` guard.
- `packages/render/src/sun-glitter/pass.ts` + `pass.test.ts`: Added `#destroyed` teardown flag + `#initToken`/`#destroyed` guards in `init()` with `try/catch` + `createRenderPipeline` sync fallback; enforced pre-`writeBuffer` `!layout` and `!useShared` standalone `colorView`/`beginRenderPass` checks; unified 5-arg `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)` across shared and standalone paths; added tests for sync fallback, 5-arg standalone viewport, pre-`writeBuffer` guard, and post-`destroy()` noop.
- `packages/render/src/valley-inversion/pass.ts` + `pass.test.ts`: Added `#destroyed` lifecycle tracking (checked across `init()` `await`s and `encode()`) and moved `!useShared` (`shared?.encoder && shared.hasDepth`) standalone `colorView`/`beginRenderPass` checks ahead of `writeBuffer(...)`; added pre-`writeBuffer` standalone guard and post-`destroy()` noop tests.
- Assertion diff: `+22 -0` `expect(` statements across the 4 `pass.test.ts` files (`0` removed or weakened assertions).

---

## Verification Matrix

- **Real Apple Metal 3 Live Parity (`node verify-sgi-live.mjs`, post-rebase on code-identical `74289afe35a8`):** `100.0000%` parity across all `f16` & `f32` configs (`maxAbs <= 0.000977`, `gt1 = 0`, `nans = 0`, `gpuErrors: []`).
- **Sequential `chromium-isolated` Browser Tests (post-rebase on `74289afe35a8`, `f16=true, sw=false`):**
  - `src/snow-squalls/pass.browser.test.ts`: `3/3` PASS (`5.95s`)
  - `src/subsun-glitter/pass.browser.test.ts`: `2/2` PASS (`3.66s`)
  - `src/sun-glitter/pass.browser.test.ts`: `1/1` PASS (`5.04s`)
  - `src/valley-inversion/pass.browser.test.ts`: `2/2` PASS (`4.02s`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`1.78s`)
- **Final Off-GPU Checks (post-rebase on `2ecf8cf4ada3`, `EXIT=0`):**
  - `biome check --vcs-enabled=false` (`7` touched `.ts` files)
  - `tsc -p packages/render/tsconfig.json --noEmit`
  - Targeted `@arcward/render` `vitest run --project node src/snow-squalls src/subsun-glitter src/sun-glitter src/valley-inversion`
  - Full `@arcward/render` `vitest run --project node`
  - `node --experimental-strip-types tools/check/src/cli.ts` (`17` checks)
  - `pnpm --filter @arcward/tool-check test`
  - `pnpm --filter @arcward/web run build`
