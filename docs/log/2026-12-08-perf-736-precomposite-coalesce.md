# Session Log: Pre-composite compute hook and CloudsPass depthless coalescing (#736 PR 1/2)

- **Date:** 2026-12-08
- **Tool / Model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/perf-736-precomposite-coalesce` (Refs `#736`)

## Summary

Moving `CloudsPass` compute dispatches (`march` + `reproject`) ahead of the post-reflections composite band (`>= PASS_ORDER.water`, `280`) removes the compute barrier between depthless color passes (`water` when depthless at `280`, `atmo-hifi-apply` at `300`, `clouds` composite at `310`, `micro-life` at `320`, `craft` at `330`), enabling `ColorPassCoalescer` to merge them into a single `rgba16float` TBDR render pass on Apple Metal 3.

## Changes

- [`packages/render/src/frame/hifi-hooks.ts`](../../packages/render/src/frame/hifi-hooks.ts): Added optional `preparePreComposite?(ctx: FrameContext): void` hook on `FrameHookPass`.
- [`packages/render/src/frame/renderer.ts`](../../packages/render/src/frame/renderer.ts): Before the first pass with `p.order >= PASS_ORDER.water` (`280`), flushes `coalescer`, clears `coalescer.setEligible(false)` / `ctx.sharedColorPass`, and runs any pass exposing `preparePreComposite(ctx)` under `timer.beginSegment(j)`.
- [`packages/render/src/clouds/pass.ts`](../../packages/render/src/clouds/pass.ts):
  - Extracted `#readyResources()` and `#prepareComputeStep(...)` shared by `preparePreComposite(ctx)` and `encode(ctx)`.
  - `preparePreComposite(ctx)` executes shadow/weather prep, uniform write, `march` compute, and `reproject` compute once per `frameSeq`, storing `#preparedComp*` state and cumulative CPU timing.
  - `encode(ctx)` skips compute on matching `frameSeq`, joins `ctx.sharedColorPass.encoder` when `!shared.hasDepth` (setting full viewport and cloud scissor rect, then restoring full scissor), and falls back cleanly to `#prepareComputeStep` + `#compPassDesc` when called standalone without `preparePreComposite` / `sharedColorPass`.
  - Resets `#preparedCompSeq`, `#preparedCompCpuMs`, and `#preparedCompActive` in `init()`, `setRing()`, and `destroy()`.
- [`packages/render/src/clouds/model.test.ts`](../../packages/render/src/clouds/model.test.ts): Added unit test covering `preparePreComposite` single-dispatch reuse per `frameSeq`, `sharedColorPass` composite without opening a render pass, and standalone fallback on un-prepared frames.
- [`packages/render/src/frame/renderer.browser.test.ts`](../../packages/render/src/frame/renderer.browser.test.ts): Added WebGPU browser test confirming `preparePreComposite` runs after `PASS_ORDER.reflections` and before `PASS_ORDER.water` with `sharedColorPass === undefined`, while order-300 (`atmosphere`) and order-310 (`clouds`) coalesce cleanly into a single depthless pass.

## Verification

All checks ran on `antigravity/perf-736-precomposite-coalesce` after the final code edit:

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `337` `@arcward/render` + `163` `@arcward/web` files checked, `0` Biome issues)
- `pnpm --filter @arcward/render exec vitest run --project node`: `89/89` files, `539/539` tests PASS
- `pnpm --filter @arcward/web run build`: PASS (`393` modules, `362 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/frame/renderer.browser.test.ts src/frame/hifi.browser.test.ts src/atmosphere-hifi/pass.browser.test.ts` (headless `apple · metal-3`): **`4/4` files, `24/24` tests PASS in `2.35 s`** (`atmo-hifi-seam-128x72.json`: `0.02%` pixel diff).
- Paired with depthless `AtmosphereHifiApplyPass` in the 12-flag `ref-high-day` (`2560x1440`) Metal 3 benchmark (PR 2/2), coalescing `apply` + `clouds` composite reduced `gpu.atmo-hifi-apply` from `1.768 ms` to `0.260 ms` (`gpu.clouds` `0.618 -> 0.404 ms`, `-1.72 ms` combined).
