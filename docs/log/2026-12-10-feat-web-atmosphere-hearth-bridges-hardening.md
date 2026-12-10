# Session log — Cohesive Atmosphere & Hearth Bridges Hardening (`weather-coupled`, `shelter-hearth`, `weather-terminator`, PR #113)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-web-atmosphere-hearth-bridges-hardening`
- **Scope:** Strictly `apps/web/src/weather-coupled/{boot.ts,render-bridge.ts,weather-coupled.test.ts}`, `apps/web/src/shelter-hearth/{boot.ts,render-bridge.ts,shelter-hearth.test.ts}`, and `apps/web/src/weather-terminator/{boot.ts,render-bridge.ts,boot.test.ts,render-bridge.test.ts}` + this session log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## Summary of changes

### 1. `apps/web/src/weather-coupled/**`
- **`render-bridge.ts`:** Exported `MAX_WEATHER_COUPLED_RING_KEY_CHARS = 256`; enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeWeatherCoupledSample`, `isWeatherCoupledPortMessage`, and `onPortMessage`; normalized `-0 -> 0`; guarded `port.addEventListener`/`port.start`, `Array.isArray(passes)`, `baseHooks`, and `obs.error` in `try/catch`; updated `activeRingKey` cleanly on `onPasses`.
- **`boot.ts`:** Exported `MAX_WEATHER_COUPLED_POLL_MS = 60_000`; guarded nullish/array `opts`/`ctx`/`pos`/`spec.atmosphere` and non-finite `pos.u`/`precipRate`/`cloudCover`/`baseS + ds`; validated `setPreviewMode` inputs strictly against `'live' | 'squall' | 'snow' | 'dust'`; isolated `ringKey`, `sharedMainRingContext`, `readCurrentView`, `weatherInto`, `doc.dispatchEvent`, and teardown hooks in `try/catch`; added `.unref?.()` on the polling interval.
- **`weather-coupled.test.ts`:** Added regression tests for prototype-polluted samples/port messages, oversized `ringKey` bounds, missing `spec.atmosphere`, invalid `setPreviewMode`, and throwing hook isolation.

### 2. `apps/web/src/shelter-hearth/**`
- **`boot.ts`:** Fixed `absS` float64 overflow at `ts0 = 1e305` by exporting `wrapShelterHearthAbsS(pos, circumferenceM?)` (modular `TILE_BASE_M` arithmetic, `-0 -> 0`) and wiring `app?.spec?.circumferenceM` into `buildHearthFromEnclosureDetail` and `buildHearthFromGearBeaconDetail`; replaced `'hearths' in detail` prototype walks with `Object.hasOwn` + `!Array.isArray` across event/patch/position guards; added `.catch(() => {})` on `app.started` to prevent unhandled rejections; isolated `readLiveView`, listener registration/removal, and teardown calls.
- **`render-bridge.ts`:** Exported `MAX_SHELTER_HEARTH_RING_KEY_CHARS = 256`, `MAX_SHELTER_HEARTH_AIR_DENSITY = 20`, and `isShelterHearthPortMessage`; enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeShelterHearthSources`, `sanitizeShelterHearthConfig`, and `onPortMessage`; capped `airDensityOverride` at `20`; isolated `baseHooks` and `obs.error`.
- **`shelter-hearth.test.ts` (new):** Added comprehensive unit test suite covering `ts0 = 1e305` wrapping, Option B skylight window suppression, prototype-pollution rejection, air-density & hearth count caps, MessagePort bridge & ring-swap isolation, beacon deduplication, rejected `app.started`, and idempotent `stop()`.

### 3. `apps/web/src/weather-terminator/**`
- **`boot.ts`:** Fixed `floorMod(absS(live.pos), C)` returning `NaN` at `ts0 = 1e305` by exporting overflow-safe `wrapTerminatorAbsS(pos, circumferenceM)`; enforced `!Array.isArray` + `Object.hasOwn` across `sim.on('view' | 'artificialRepairs')`, `live.pos`, and `computeTerminatorCaptionCue`; guarded missing `live.look`; bounded `pollMs <= 60_000` with `.unref?.()`; isolated `readCurrentView`, `readLiveView`, `climateProvider`, `climateInto`, `obs.event`, `nowFn`, `doc.dispatchEvent`, and teardown hooks.
- **`render-bridge.ts`:** Exported `MAX_TERMINATOR_RING_KEY_CHARS = 256`; guarded `null` pass entries in `takesTerminatorWeather` and `Array.isArray(passes)` in `onPasses`; enforced `!Array.isArray` + `Object.hasOwn` across `isTerminatorWeatherPortMessage` and `onPortMessage`; isolated `ringKey`, `bindPort`, `baseHooks`, and `obs.error`.
- **`boot.test.ts` & `render-bridge.test.ts`:** Added regression tests for `ts0 = 1e305` microclimate evaluation, prototype-polluted sim/port payloads, null pass entries, oversized `ringKey` rejection, and throwing hook isolation.

## Verification
- `./node_modules/.bin/biome check apps/web/src/weather-coupled apps/web/src/shelter-hearth apps/web/src/weather-terminator`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/weather-coupled/ src/shelter-hearth/ src/weather-terminator/ src/skeleton/bundle-diet.test.ts`): **5/5 files, 24/24 PASS (`1.50 s`, `evaluateNow = 0.00165 ms/poll` vs `0.50 ms` budget)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules)**
