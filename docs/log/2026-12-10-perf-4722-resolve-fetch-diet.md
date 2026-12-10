# 2026-12-10 — `ResolvePass` Retina fetch & register diet (Refs #4722)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4722-resolve-fetch-diet`
**Refs:** `#4722` (MacBook Retina GPU budgets), board `#11894` / `#11895`

## Why

At MacBook Retina `2880x1800` backing / `2429x1518` internal (`5.184M` threads), `gpu.resolve` measures `0.720 ms` (`macbook-coastal-high`) against an irreducible DRAM bandwidth floor of `~0.47 ms` (`141.9 MB` across `sceneColor`, `sceneDepth`, `motionTex`, `historyTex`, `historyOut` at Apple Silicon SLC-assisted `~300 GB/s`), leaving `~0.25 ms` of texture-op, register-pressure, and tail-latency headroom (`15–20` texture ops/thread = `78–104M` ops/frame).

## What changed

Strictly scoped to `packages/render/src/resolve/` plus this log (`0` changes to `packages/core`, `apps/web`, `frame/renderer.ts`, or lockfiles):

1. **(1a) 5-tap `+` cross neighborhood (`resolve-compute.wgsl`):** Dropped the 2 alternating checkerboard diagonal taps (`rawD0`/`rawD1`) and scaled `sum1`/`sum2` by `9/5`. Cuts `-28.6%` `sceneColor` `textureLoad`s (`-10.4M`/frame), frees `-6` live `f32` VGPRs (`21 -> 15`) across the depth+motion burst, removes `2` `toWorkFast` calls/thread, and removes checkerboard diagonal edge jitter.
2. **(1b) `1x textureGather` `2x2` nearest-depth dilation (`resolve-compute.wgsl`):** Replaced 5 `textureLoad(sceneDepth)` calls with a single `textureGather(sceneDepth, linearClamp, (vec2<f32>(g0) + 1.0) * invInSize)` straddling `inPos` (exact `g0 + 0.5` texel midpoint), cutting `-80%` depth texture ops (`-20.7M`/frame).
3. **(1c) Zero-fetch YCoCg `soft` synthesis (`resolve-compute.wgsl`):** Synthesizes the `soft` blend input incrementally in working `hvec3` YCoCg from the already-loaded `+` cross (`centre + wx*(cH - centre) + wy*(cV - centre)`, branchless `select`, strictly convex inside `[lo, hi]`) and calls `resolvePrepare` + `resolveFinalize` directly — eliminating the serialized tail `textureSampleLevel(sceneColor)` + `toWorkFast` that fired on ~55% of moving upscaled pixels.
4. **(1d) Bit-exact sky `motionTex` skip + texel-center Catmull-Rom bypass (`resolve-compute.wgsl`, `resolve.wgsl`):**
   - Guards `textureLoad(motionTex)` behind `if (nearDepth > 0.0)` inside `if (params.mode.y <= 0.5)`, skipping `~2M` loads + `~6 MB` reads on sky pixels where `prepass` never writes motion.
   - Bypasses 5-tap Catmull-Rom in `resolvePrepare` when `min(abs(fract(prevUv * outSize - 0.5) - 0.5)) > 0.36` (within `0.14 px` of a history texel center on both axes, where `|w0| + |w3| < 0.075` and bilinear matches cubic).
5. **Unit tests (`resolve-shader.test.ts`):** Updated depth fetch ordering anchor to `textureGather(sceneDepth`, added WGSL structural checks for `(1a)–(1d)`, and added mathematical invariant tests for `2x2` gather quad containment, convex `soft` synthesis, and texel-center cubic bypass weights.

## Off-GPU verification

- `biome check packages/render/src/resolve/resolve-shader.test.ts`: clean (`0` errors, `0` warnings).
- `tsc --noEmit` (`@arcward/render` + `@arcward/web`): pass (`0` errors).
- `vitest run --project node --repeats 10 src/resolve/resolve-shader.test.ts`: **`5/5` tests × 10 PASS** (`621 ms`).
- `pnpm check --browser=none`: **PASS in `24 s`** (`19/19` repo checks in `3.3 s`, `@arcward/render:lint` `1,136` files clean, `@arcward/render:test:node` **`294/294` files / `2,087/2,087` tests**, `@arcward/web:test:node` **`272/272` files / `1,543/1,543` tests**, `@arcward/web:build` PASS).

## Pending on `[gpu-lock]`

- Individual Metal 3 ablation of `(1a)`, `(1b)`, `(1c)`, `(1d)` on `macbook-coastal-high` + balanced paired `ABBAABBA` on `macbook-great-bare-high` and `macbook-coastal-high` (keeping ONLY verified wins!).
- Real Metal 3 `resolve/pass.browser.test.ts` (`14/14`, incl. `taa.change > 0.7`, `taa.error < plain.error * 0.85`, moving-object motion vectors, star disc HDR) + `resolve/rebase.browser.test.ts` (`2/2`).
- `7/7` hardware visual parity (`pnpm bench --visual --hardware`).
- Full `pnpm check`.
