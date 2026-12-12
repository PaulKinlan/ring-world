# 2026-12-11 — `fix-5000-lightning-hdr-flash` (`#5000`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Issue:** `#5000` (`Lightning does not tell the HDR highlight gain when it flashes`, Design 42 / `#4893`)
**Status:** Ready for review & merge (`PR #5237`, `Closes #5000`; wired `WeatherPass` lightning pulses -> `PostPass.setFlashActive(active)` via `HifiFrameContext` without modifying `Renderer.frame()`).

## Planned & implemented changes

- `packages/render/src/frame/hifi-hooks.ts`: adds `flashActive?`, `flashFrameSeq?`, `flashSource?`, `FlashLimitTarget`, and zero-alloc `notifyPostFlashActive(ctx, active, source)` so any flash-emitting pass before `PASS_ORDER.post` activates `PostPass.setFlashActive(true)` for that frame without clobbering sibling flash sources.
- `packages/render/src/weather/pass.ts`: notifies `PostPass.setFlashActive(true)` whenever `WeatherPass` renders a lightning sky flash (`lightningFlash > 1e-4`), clears `setFlashActive(false)` when lightning stops (including calm/vacuum skip frames) or on `destroy()`, and preserves external/sibling flashes cleanly.
- Tests & measurements: Node unit tests (`packages/render/src/weather/pass.test.ts`), Chromium WebGPU test proving `HDR gain === 1` (`hdrLimit === 0`) on lightning frames (`packages/render/src/post/hdr-gain.browser.test.ts`), and HDR `analyzeRgbaFlashFrames` (`tools/bench/src/flash.ts`) run recorded below.

## Checks & measurements

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --repeats 3 src/post/hdr-gain.browser.test.ts src/weather/pass.browser.test.ts`: `2/2` files / `10/10` tests PASS x3 repeats (`1.40 s`) on Metal 3 (`f16=true, sw=false`; proves `hdrLimit === 0` and exact `H = 1` output during `WeatherPass` lightning frames and clean headroom recovery on calm frames).
- `analyzeRgbaFlashFrames` (`tools/bench/src/flash.ts`) over real WebGPU Metal 3 HDR (`outputRange: 'extended'`, `hdrHeadroom: 2.5`) `WeatherPass` + `PostPass` 45-frame storm sequence (`4,400 ms` @ `100 ms`): `calmWarmLimits: [1, 1, 1, 1]`, `flashFrameLimits: [0, 0, 0, 0, 0, 0]`, `passed: true`, `maxFrameGeneralFlashesPerS: 0`, `maxRegionalGeneralFlashesPerS: 1`, `peakGeneralRegionFraction: 0`, `maxFrameRedFlashesPerS: 0`, `maxRegionalRedFlashesPerS: 0`, `maxDeltaL: 0.1323`, `pageErrors: []`, `gpuErrors: []`.
- `pnpm bench --flash-check flash-eclipse-pan --duration 3 --json`: `passed: true` (`frameCount: 48`, `durationMs: 4951`, `maxFrameGeneralFlashesPerS: 0`, `maxRegionalGeneralFlashesPerS: 1`, `maxDeltaL: 0.2289`).
- Full uncached `TURBO_FORCE=true pnpm check --strict`: run on final clean committed HEAD (receipt posted on `PR #5237`).
