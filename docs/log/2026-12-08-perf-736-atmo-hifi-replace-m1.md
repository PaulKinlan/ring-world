# 2026-12-08 · perf(render): replace legacy M1 sky & atmosphere passes when `atmo-hifi` is active (`Refs #736`)

- **Tool / model:** Antigravity (Gemini 4 Neon)
- **Branch:** `antigravity/fix-736-skip-legacy-atmo`
- **Issue:** `Refs #736`

## Root cause

`packages/render/src/frame/passes.ts` (`discoverPasses()`) only globs `src/*/pass.ts`. Under `?flags=atmo-hifi` alongside the default M1 flags (`render-sky`, `render-atmosphere`), the auto-discovered `Renderer` pipeline in `apps/web` only instantiated `AtmosphereHifiPass` (`order = 20`, prepare LUTs + SkyView + SkyLight + 3D froxel volume), while `HifiSkyPass` (`order = 260`) and `AtmosphereHifiApplyPass` (`order = 300`) were never instantiated outside standalone workbenches. As a result:

1. `AtmosphereHifiPass` computed 3D aerial-perspective froxels every frame that no pass in the live app consumed.
2. Legacy M1 `SkyPass` (`gpu.sky`) and legacy M1 `AtmospherePass` (`gpu.atmosphere`, `0.641 / 0.993 ms` p50/p95 high and `0.337 / 0.894 ms` low on Apple Metal 3, exceeding the `0.50 / 0.40 ms` budgets) continued compiling shaders, allocating 512 KB LUTs, and shading every frame.

## Changes

- `packages/render/src/frame/passes.ts`: added optional `replaces?: readonly string[]` to `PassModule`; `enabledPasses()` omits any pass folder ID listed in `replaces` of an active pass (leaving M1 untouched when `atmo-hifi` is off and leaving explicit inline workbench/test entries untouched).
- `packages/render/src/frame/hifi-hooks.ts`: added optional `companionPasses?(flags: ReadonlySet<string>): readonly RenderPass[]` hook on `FrameHookPass`.
- `packages/render/src/frame/renderer.ts`: tracked `#autoDiscover = opts.passes === undefined`; during `#initPasses()`, auto-discovered passes that expose `companionPasses` initialize their companion passes under `gpuErrorScope` (with isolated failure cleanup and full stale-gen / teardown cleanup) and sort them into the frame loop by `order`, so `onPasses` (e.g. `worldgen-link.ts` `uploadOverview`) sees `HifiSkyPass` automatically.
- `packages/render/src/atmosphere-hifi/pass.ts`: exported `replaces = ['sky', 'atmosphere']` and implemented `companionPasses(flags)` returning `HifiSkyPass` (when `render-sky` is enabled) and `AtmosphereHifiApplyPass` (when `render-atmosphere` is enabled), honoring `no-render-sky` / `no-render-atmosphere`.
- `packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`: updated `setRing(ring)` to match `SkyPass.setRing(ring)` by resetting `#hasExternalOverview = false` and refreshing the stand-in overview until the new ring's overview bands arrive.
- Tests: added pass-replacement tests in `packages/render/src/frame/passes.test.ts`, companion-pass & `setRing` unit tests in `packages/render/src/atmosphere-hifi/lifecycle.test.ts`, and an auto-discovered `Renderer` WebGPU integration test in `packages/render/src/atmosphere-hifi/pass.browser.test.ts`.

## Apple Metal 3 Measurements (`ref-high-day`, 12-flag combined M1.5 + M2 stack, 4 s, headless Chrome 159.0.8154.6)

| Tier | Metric | Before (`main` `6dc8737`) | After (`antigravity/fix-736-skip-legacy-atmo`) | Notes |
| --- | --- | --- | --- | --- |
| High (`hero`) | `gpu.atmosphere` (legacy M1) | `0.641 / 0.993 ms` (p99 `1.638 ms`) | **removed (`0.000 ms`)** | Legacy M1 `AtmospherePass` not instantiated |
| High (`hero`) | `gpu.sky` (legacy M1) | `0.242 / 0.424 ms` (p99 `0.664 ms`) | **removed (`0.000 ms`)** | Legacy M1 `SkyPass` not instantiated |
| High (`hero`) | `gpu.atmo-hifi-apply` (M1.5 froxel) | not running | `0.740 / 1.579 ms` (`0.383×` of `gpu.post` vs `0.448×` before) | Active M1.5 froxel apply; init frames (`gpu.tonemap`) dropped `63 -> 2`, total frames `223 -> 327` |
| High (`hero`) | `gpu.hifi-sky` (M1.5 SkyView) | not running | `0.329 / 0.851 ms` (`0.170×` of `gpu.post` vs `0.169×` before) | Active M1.5 Hillaire sky + arch overview |
| Low (`laptop`) | `gpu.atmosphere` -> `gpu.atmo-hifi-apply` | `0.337 / 0.894 ms` (p99 `1.153 ms`) | **`0.303 / 0.744 ms` (p99 `0.884 ms`)** | **-10.1% p50 / -16.8% p95 / -23.3% p99**, 0 errors |
| Low (`laptop`) | `gpu.sky` -> `gpu.hifi-sky` | `0.242 / 0.589 ms` (p99 `0.954 ms`) | **`0.215 / 0.541 ms` (p99 `0.551 ms`)** | **-11.2% p50 / -8.1% p95 / -42.2% p99**, 0 errors |

Errors: `0` WebGPU validation errors, `0` console errors, `0` page errors on both `high` and `low`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`310` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/ src/atmosphere-hifi/ src/atmosphere/`: PASS (**12/12** files, **58/58** tests, `1.44 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts src/atmosphere/pass.browser.test.ts src/frame/hifi.browser.test.ts src/frame/renderer.browser.test.ts`: PASS (**4/4** files, **24/24** WebGPU tests, `2.28 s`; `atmos-seam-128x72.json` `0.00%`, `atmo-hifi-seam-128x72.json` `0.02%`)
