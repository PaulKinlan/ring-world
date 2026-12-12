# 2026-12-11 — `fix-5000-lightning-hdr-flash` (`#5000`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Issue:** `#5000` (`Lightning does not tell the HDR highlight gain when it flashes`, Design 42 / `#4893`)
**Status:** In progress (Draft PR opened; wiring `WeatherPass` lightning pulses -> `PostPass.setFlashActive(active)` via `HifiFrameContext` without modifying `Renderer.frame()`).

## Planned & implemented changes

- `packages/render/src/frame/hifi-hooks.ts`: adds `flashActive?`, `flashFrameSeq?`, `flashSource?`, `FlashLimitTarget`, and zero-alloc `notifyPostFlashActive(ctx, active, source)` so any flash-emitting pass before `PASS_ORDER.post` activates `PostPass.setFlashActive(true)` for that frame without clobbering sibling flash sources.
- `packages/render/src/weather/pass.ts`: notifies `PostPass.setFlashActive(true)` whenever `WeatherPass` renders a lightning sky flash (`lightningFlash > 1e-4`), clears `setFlashActive(false)` when lightning stops (including calm/vacuum skip frames) or on `destroy()`, and preserves external/sibling flashes cleanly.
- Tests & measurements: Node unit tests (`packages/render/src/weather/pass.test.ts`), Chromium WebGPU test proving `HDR gain === 1` (`hdrLimit === 0`) on lightning frames (`packages/render/src/post/hdr-gain.browser.test.ts`), and HDR `analyzeRgbaFlashFrames` (`tools/bench/src/flash.ts`) run recorded below.

## Checks & measurements

- Pending off-GPU checks and `[chromium-slot]` WebGPU + `analyzeRgbaFlashFrames` run.
