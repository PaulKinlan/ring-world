# Session Log: Web Transit v4 — Prototype-Safe Bridge & Actions, Overflow-Safe Wrap/Delta, Closed-Context Audio & Mobile Dialog Clamps

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-transit-v4-bridge-overflow-proto-audio`
- **Scope:** `apps/web/src/transit/{render-bridge.ts,audio.ts,boot.ts,transit.test.ts}`

## Summary of Changes

1. **Prototype-Safe Render-Worker Bridge & Telemetry Sanitization (`apps/web/src/transit/render-bridge.ts`):**
   - Exported `TRANSIT_RIDE_MAX_RING_KEY_CHARS = 256`.
   - Hardened `isTransitRidePortMessage` and `onPortMessage` with `Object.hasOwn` strictly on plain structured-cloned `msg`, `data`, `telemetry`, and `flicker` objects (never on DOM `MessageEvent` wrappers).
   - Added `sanitizeTransitRideTelemetry()` rejecting non-finite numbers (`progress`, `visualSpeedMps`, `effectiveG`, `altitudeM`), invalid `phase`/`direction`, malformed `flicker`, and oversized `ringKey` (`> 256`).
   - Isolated `obs.error` inside `pushToTakers` and `port.addEventListener` inside `bindPort`.

2. **Closed-Context Audio Short-Circuit & Isolated Worklet Calls (`apps/web/src/transit/audio.ts`):**
   - Guarded nullish/array `opts`, non-function `nowMs` / `createAudioContext` / `createAudioHandle`, and throwing `nowFn()` calls.
   - Short-circuited `ensureHandle()` when `ownedCtx.state === 'closed'` so closed contexts never allocate a worklet handle.
   - Isolated `handle.applySnapshot()`, `handle.triggerCue()`, and `handle.setVolume()` inside `try/catch` so audio worklet faults never interrupt live transit rides.

3. **Overflow-Safe Wrap/Delta, Prototype-Safe Actions/Relay Events, `.aw-clean` Parity & Mobile CSS (`apps/web/src/transit/boot.ts`):**
   - Exported `MAX_TRANSIT_STATION_ID_CHARS = 128`, `wrapTransitPosAbsS()`, and `safeTransitDeltaS()`.
   - Replaced overflow-prone `pos.ts0 * TILE_BASE_M + pos.s` in `buildTrunkCandidateIds()` and bare `deltaPosS()` in `posDistance3dM()` with modular `TILE_BASE_M` wrapping finite at `ts0 = 1e305` and on non-quantized cylinder circumferences.
   - Hardened `handleAction()` and `onRelayRepaired()` with `Object.hasOwn` and C0/C1/DEL control-character stripping + length bounds on `stationId`/`fromId`/`toId`.
   - Added `.aw-clean` selector parity in `isTransitCleanViewActive()`, guarded nullish/array `opts`, called `.unref?.()` on the polling interval timer, added `max-height: max(220px, calc(100dvh - 32px))` + `overscroll-behavior: contain` + `overflow-wrap: anywhere` inside `@media (max-width: 600px) dialog.aw-transit-dialog` before the `:where(body:has(...))` yields, and added `forced-color-adjust: auto` on `.aw-tr-v3-badge` inside `@media (forced-colors: active)`.

4. **Regression Tests (`apps/web/src/transit/transit.test.ts`):**
   - Added tests verifying `ts0 = 1e305` and non-quantized ring wrap/delta, prototype-inherited port/telemetry rejection, oversized `ringKey` rejection, closed `AudioContext` short-circuit, `.aw-clean` `KeyZ` suppression, and mobile/forced-colors CSS contracts.

## Verification

- `./node_modules/.bin/biome check apps/web/src/transit`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/transit/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 22/22 PASS (`1.42 s`; `transit-boot-poll = 0.0133 ms`, `timetable = 0.139 us/call`)**
- `@arcward/web` real Chromium (`src/transit/transit.browser.test.ts`): **1/1 file, 1/1 PASS (`43 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS**
