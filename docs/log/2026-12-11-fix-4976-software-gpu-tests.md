# 2026-12-11 — Fix Software-WebGPU Failures in `ocean-seam`, `hifi`, `waterfalls`, and `warp-streaks` (`Closes #4976`)

- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/fix-4976-software-gpu-tests`
- **Base `origin/main`:** `faa7969f4` (post-`#4997` / `#4993` merge after initial branch off `7d5d5f064`)

## Root Causes

1. **`packages/render/src/terrain/ocean-seam.browser.test.ts` (`all 3 tests: Error: Timed out waiting for condition`):**
   - `TerrainPass.init()` compiles 8 WGSL render pipelines in `Promise.all` alongside `DepthProbePass`, yet `waitFor()` timed out after only `4_000 ms` on software WebGPU (`SwiftShader` / `llvmpipe`).
   - Sequential scenarios (`m15Day`, `m1Day`, `m15Night` in test 1, plus both sub-scenarios in tests 2 & 3) left every prior `Renderer` + `TerrainPass` device/tile cache alive until `afterEach()`, amplifying GPU memory & CPU JIT pressure.
2. **`packages/render/src/waterfalls/pass.browser.test.ts` (2 failures):**
   - `"renders 300 m cataract golden shot ..."`: `waitFor()` waited at most `15_000 ms` for 4 concurrent WebGPU passes (`sky` + `terrain` 8 pipelines + `atmosphere` + `waterfalls` 3 pipelines) inside a `90_000 ms` test.
   - `"draws visible sunlit 5 km rim cascade at 200 km distance ..."`: commit `5c7c4d260` (`#4602`) halved render resolution on `software` GPU from `256×144` to `128×72`, making the 97.5 m-wide cascade sub-pixel at 200 km distance so peak pixel delta dropped from `> 8` to `4`.
3. **`packages/render/src/frame/hifi.browser.test.ts` (`m1=[147,180,126,255] hifi=[145,180,123,255]`):**
   - Commit `a5ce8c029` (`#4644`) shrank the `software` tier of `"produces a pixel-identical terrain capture..."` from `128×72` to `96×54`, shifting sample pixel `(9, 12)` onto a coplanar terrain LOD reversed-Z depth tie (`depthCompare: 'greater'` keeps first draw, `'equal'` keeps last draw -> `3` LSB delta vs `<= 2` expected).
4. **`packages/render/src/warp-streaks/pass.browser.test.ts` (`expected 30.56 to be less than 25`):**
   - Its `isSoftwareWebGpuAdapter` timestamp cap (`25.0 ms`) was tighter than sibling `diamond-dust` / `sky-rainbow` software caps (`50.0 ms`), tripping under container jitter.

## What Was Done

- **`packages/render/src/terrain/ocean-seam.browser.test.ts`:** Raised `waitFor` default `timeoutMs` from `4_000` to `45_000` and wrapped every `Renderer` lifecycle in `try { ... } finally { r.destroy(); }` so previous terrain pipelines/caches release immediately before the next scenario starts. Kept every physics, depth-probe, and pixel assertion intact.
- **`packages/render/src/waterfalls/pass.browser.test.ts`:** Raised `waitFor` default timeout from `15_000` to `45_000`, restored `256×144` on the 3-pass non-terrain `rim-cascade-5km` visibility scenario (preserving `maxPixelDiff > 8`), and destroyed `r` in `finally` before creating `occR`.
- **`packages/render/src/frame/hifi.browser.test.ts`:** Restored `software: { width: 128, height: 72 }` (still `9.2k` pixels) pending real SwiftShader confirmation on `[chromium-slot]`.
- **`packages/render/src/warp-streaks/pass.browser.test.ts`:** Raised software-only GPU timestamp cap from `25.0` to `50.0 ms` while keeping the hardware GPU cap strictly `<= 1.2 ms` (`<= 0.12 ms` target).

## Verification

- `biome check` (`4` edited files): passed (`0` warnings/errors).
- `pnpm --filter @arcward/render typecheck`: passed (`0` errors).
- Uncached `pnpm check --browser=none` (`7d5d5f064` -> `f7651ad4a`): passed (`49 s` uncached pre-commit, `7 s` on `f7651ad4a`; `19/19` repo checks, `@arcward/render` `298/298` / `2,111/2,111`, `@arcward/web` `302/302` / `1,748/1,748`).
- **Chrome 159 SwiftShader (`--use-webgpu-adapter=swiftshader`, `software=true`, `f16=false`, `maxWorkers=1` on `f7651ad4a`):** **`4/4` files / `16/16` tests passed (`0` failures) in `58.69 s`**:
  - `frame/hifi.browser.test.ts`: `4/4` (`6.53 s`, pixel-identical capture `6,393 ms` at `128×72`).
  - `waterfalls/pass.browser.test.ts`: `7/7` (`23.34 s`, cataract golden `0.99%` `< 2%` in `6,876 ms`, `200 km` rim cascade at `256×144` `maxPixelDiff > 8` in `7,417 ms`, `42°` rainbow `chromaDelta=59` in `2,556 ms`).
  - `terrain/ocean-seam.browser.test.ts`: `3/3` (`26.82 s`: `8,102 ms`, `5,165 ms`, `13,551 ms`).
  - `warp-streaks/pass.browser.test.ts`: `2/2` (`342 ms`; `320x180 f16=false software=true p50=1.0536 ms`, `cap=50 ms`).
- **Full uncached Apple Metal 3 `[chromium-slot]` `pnpm check` (`0d67a0270`, post-`#4997`):** **`pnpm check passed on 0d67a0270 in 40 s`** (`19/19` repo checks in `3.2 s`; `@arcward/render:test:browser` `0` cached: **`179 passed | 1 skipped (180)` files / `531 passed | 1 skipped (532)` tests in `16.55 s`** — `ocean-seam` `573 ms`, `hifi` `576 ms`, `waterfalls/pass` `1,082 ms`, `warp-streaks` `112 ms` at `1920x1080 f16=true sw=false p50=0.0276 ms`; `@arcward/web:test:node` **`303/303` files / `1,752/1,752` tests in `16.22 s`**).
