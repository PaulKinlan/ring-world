# Session Log: AtmosphereHifiApplyPass depthless coalescing & fast-math / ray-differential ALU cuts (#736 PR 2/2)

- **Date:** 2026-12-08
- **Tool / Model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/perf-736-atmo-hifi-sky` (stacked on `origin/main@c0eac24` after `PR #924` & `PR #925`; `Refs #736`)

## Root Cause (`apple · metal-3` 12-flag `2560x1440`)

1. On `apple · metal-3` (`2560x1440`), `AtmosphereHifiApplyPass` (`order 300`) previously attached `{ depthView, depthReadOnly: true }` (`44.2 MB` combined `rgba16float` + `depth32float` exceeding the ~24 MB SLC) and prevented `ColorPassCoalescer` from sharing the open render pass with `CloudsPass` composite (`order 310`, via `PR #925`) and `MicroLifePass` (`order 320`), charging `1.53–1.82 ms` even when the fragment shader returned early.
2. `apply.wgsl` and `hifi-sky.wgsl` executed hardware `atan2`, `asin`, `pow`, quad derivatives (`dpdx`/`dpdy`), and an extra 3D `froxelTex` sample past `maxDist * 1.45` (`tail == 1`).

## Changes

- [`packages/render/src/atmosphere-hifi/apply-pass.ts`](../../packages/render/src/atmosphere-hifi/apply-pass.ts):
  - Removed `SCENE_DEPTH_FORMAT`, `#depth`, `depthStencilAttachment`, and pipeline `depthStencil` (the shader already exits cleanly on `depth <= 0.0`).
  - Added `ctx.sharedColorPass` coalescing (`if (shared && !shared.hasDepth)` sets viewport/scissor, binds pipeline & bind group, and calls `draw(3)` on `shared.encoder` cleanly while keeping `PR #924`'s `HIFI_APPLY_INSIDE_AIR` pipeline selection on both paths).
- [`packages/render/src/atmosphere-hifi/common.wgsl`](../../packages/render/src/atmosphere-hifi/common.wgsl):
  - Added minimax `hifiFastAsin` (`max err 6.75e-5 rad`) and `hifiFastAtan2` (`max err 2.03e-4 rad`, `< 0.006` texel on `192x96` LUT) and switched `hifiSampleSkyView` to use them while keeping `#924`'s `invDim` vectorization.
- [`packages/render/src/atmosphere-hifi/apply.wgsl`](../../packages/render/src/atmosphere-hifi/apply.wgsl):
  - Skipped the 3D `froxelTex` fetch when `dNearM >= maxDist * 1.45` (`tail == 1`), replaced `pow(max(sv.a, 1e-4), frac)` with `exp2(frac * log2(max(sv.a, 1e-4)))`, and switched `phiHit` to `hifiFastAtan2`.
- [`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`](../../packages/render/src/atmosphere-hifi/hifi-sky.wgsl):
  - Passed flat analytic `rayDx` / `rayDy` screen step vectors from `vs()` to `fs()`, replacing `dpdx(dir)` / `dpdy(dir)` quad derivatives.
  - Switched `atan2` calls in starfield galactic dust, inner-arch `phi`, and rim `wallPhi` to `hifiFastAtan2`, and `pow` in `hskySampleNearAtmos` to `exp2(frac * log2(...))`.
- [`packages/render/src/atmosphere-hifi/lifecycle.test.ts`](../../packages/render/src/atmosphere-hifi/lifecycle.test.ts):
  - Added unit test verifying `AtmosphereHifiApplyPass` draws into `!shared.hasDepth` `sharedColorPass` without opening a render pass and omits `depthStencilAttachment` when opening a standalone pass.

## Verification & Measurements

All checks ran on `antigravity/perf-736-atmo-hifi-sky` (`c0eac24` + PR 2/2) after the final code edit:

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `337` `@arcward/render` + `166` `@arcward/web` files, `0` Biome issues)
- `pnpm --filter @arcward/render exec vitest run --project node`: `89/89` files, `545/545` tests PASS (`4.53 s`)
- `pnpm --filter @arcward/web run build`: PASS (`401` modules, `401 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts src/clouds/pass.browser.test.ts src/frame/renderer.browser.test.ts src/frame/hifi.browser.test.ts` (headless `apple · metal-3`): **`4/4` files, `24/24` tests PASS in `3.47 s`** (`atmo-hifi-seam-128x72.json`: `0.02%` px diff; grazing-ray max step `1.0`)
- `pnpm bench --visual --hardware` (`1920x1080`, `apple · metal-3`): **`4/4` committed baselines PASS** (`ref-first-light` `0.08%`, `ref-from-the-ridge` `0.01%`, `ref-into-the-star` `0.13%`, `ref-long-dusk` `0.02%`; `mean Δ <= 0.18`)
- `node tools/bench/gpu-checks/render-atmosphere-hifi.ts --headless --seconds=2` (`apple · metal-3`, `0` errors): **15/15 non-overlapped active-clock budgets PASS** (`laptop 1248x702` worst p95 `prepare 0.050 / hifi-sky 0.307 / apply 0.126`; `hero-1080p` `0.024 / 0.236 / 0.110`; `hero-1440p` `0.017 / 0.251 / 0.116`)
- **12-flag `ref-high-day` & `ref-first-light` (`apple · metal-3`, `0` errors):**
  - `2560x1440 hero ref-high-day`: `gpu.atmo-hifi-apply` **`0.296 / 0.649 ms`** (vs pre-PR baseline `1.768 / 3.166 ms` -> `-83%` p50; `no-clouds`: **`0.264 / 0.431 ms`**), `gpu.clouds` `0.509 / 1.085 ms`, `gpu.micro-life` `0.000 ms`, `gpu.atmosphere-hifi` `0.069 / 0.175 ms`, `gpu.hifi-sky` `1.043 / 1.431 ms` (standalone pre-`sceneCopy` `2560x1440` `rgba16float + depthReadOnly` TBDR pass cost; follow-up opaque+sky `[200..sceneCopy)` coalescing can address remaining standalone sky pass overhead)
  - `2560x1440 hero ref-first-light`: `gpu.atmo-hifi-apply` **`0.221 / 0.450 ms`** (`<= 0.50 ms` p50 & p95 PASS), `gpu.clouds` **`0.242 / 0.461 ms`**
  - `1920x1080 laptop ref-high-day`: `gpu.atmo-hifi-apply` **`0.204 / 0.277 ms`** (`<= 0.40 ms` p50 & p95 PASS), `gpu.clouds` `0.384 / 0.523 ms` (`<= 0.90 ms` PASS), `gpu.atmosphere-hifi` `0.045 / 0.076 ms`
