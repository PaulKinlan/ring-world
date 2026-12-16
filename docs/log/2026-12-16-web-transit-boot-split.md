# Session Log — 2026-12-16 — `web(transit): modularize 1,745-LOC transit/boot.ts`

- **Task:** `#6961` (`Refs #5374`)
- **Branch:** `antigravity/web-transit-boot-split-6961` (`origin/main` @ `ce3d483ad`)
- **Author:** `[antigravity worker]`

## What changed

Modularized `apps/web/src/transit/boot.ts` (`1,745` LOC, the `#1` remaining `@arcward/web` god-file) into cohesive, strictly acyclic submodules under `apps/web/src/transit/boot/`:

- `apps/web/src/transit/boot/helpers.ts` (`390` LOC): constants (`TRANSIT_HOTKEY_CODE`, `TRANSIT_POLL_MS`, `TRANSIT_RIDE_STEP_MS`, scan/UI bounds), interfaces (`TransitAppHandle`, `TransitBootHandle`, `AttachTransitBootOptions`, `ActiveRideState`, `TransitUiRefs`, `TransitBootState`), overflow-safe arc wrapping/deltas (`wrapTransitPosAbsS`, `safeTransitDeltaS`), candidate ID grid enumeration (`buildTrunkCandidateIds`), sanitization (`sanitizeTransitStationId`), and hotkey/Escape clean-view + modal overlay guards (`shouldIgnoreTransitHotkey`, `shouldCloseTransitOnEscape`).
- `apps/web/src/transit/boot/ui.ts` (`282` LOC): colocated `TRANSIT_V3_STYLE_ID`, `TRANSIT_V3_CSS` (preserving `.aw-clean`, `html.aw-clean`, `body.aw-clean`, `display: none` rules and `prefers-reduced-motion` / `forced-colors` support alongside the DOM-mounting strip helper for `clean-view-coverage.test.ts`), refcounted style mount/release (`acquireTransitV3Styles`, `releaseTransitV3Styles`), and strip DOM lifecycle (`createEmptyTransitUiRefs`, `removeTransitDialogStrip`, `syncTransitDialogStrip`).
- `apps/web/src/transit/boot/discovery.ts` (`445` LOC): `createTransitDiscoveryHelpers` handling lazy `RingContext` lookup, progressive trunk scanning (`startProgressiveTrunkScan`, `flushProgressiveTrunkScan`), proximity station discovery, M4/M5 timetable + Option-B corridor context sampling, `buildSnapshot`, `dispatchPanel`, `emitRenderTelemetry`, `getRelayStage`, and `refreshAndPublish`.
- `apps/web/src/transit/boot/actions.ts` (`506` LOC): `createTransitRideActions` handling compressed ride trajectory stepping (`tick`), arrival disembarkation (`completeRide`), UI/relay action dispatch (`open-selector`, `close-selector`, `select-station`, `repair-segment`, `board-route`, `abort-ride`), and monotonic relay restoration (`restoreRelayInternal`).
- `apps/web/src/transit/boot/events.ts` (`235` LOC): `attachTransitBootListeners` wiring DOM (`TRANSIT_RIDE_READY_EVENT`, `TRANSIT_RIDE_ACTION_EVENT`, `TRANSIT_RELAY_REPAIRED_EVENT`), capture-phase `keydown`, `app.onRingChange`, interval polling (`intervalMs` clamped to `[16, 2_147_483_647]` or disabled at `0`), and full `stop()` teardown.
- `apps/web/src/transit/boot.ts` (`250` LOC): preserved thin coordinator entrypoint (`attachTransitBoot`, reading `cylinderLightSourcesOn(app)` once and forwarding `cylinderSources` directly into `sampleShadowFlickerInto` per `cylinder-light-sources-web-callers.test.ts`) and exact re-exports (`15` runtime exports matching the original barrel).
- `apps/web/src/transit/boot/barrel.test.ts` (`68` LOC): locks exact runtime named export parity (`15` symbols), `<= 600` LOC ceiling across `boot.ts` and all `boot/*.ts` implementation files, and acyclic DAG across `boot/*`.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"apps/web/src/transit/boot.ts": 1745` (`-1,745` cap LOC).

## Line counts (`wc -l`)

| File | LOC |
| --- | --- |
| `apps/web/src/transit/boot.ts` | `250` |
| `apps/web/src/transit/boot/actions.ts` | `506` |
| `apps/web/src/transit/boot/discovery.ts` | `445` |
| `apps/web/src/transit/boot/helpers.ts` | `390` |
| `apps/web/src/transit/boot/ui.ts` | `282` |
| `apps/web/src/transit/boot/events.ts` | `235` |
| `apps/web/src/transit/boot/barrel.test.ts` | `68` |

## Checks

- `pnpm exec biome check --write apps/web/src/transit/boot.ts apps/web/src/transit/boot tools/check/src/ratchets/god-files-allowlist.json`: passed (`Checked 8 files` initially; `Checked 7 files` after `sampleShadowFlickerInto` wiring).
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/cylinder-light-sources-web-callers.test.ts src/transit/`: passed (`5` test files, `24` tests).
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/clean-view-coverage.test.ts`: passed (`1` test file, `3` tests).
- Stage-1 (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on 6ef153783 in 30 s` (`repo checks` `4.0 s`, `@arcward/tool-check` + `@arcward/web` build/typecheck/lint/`484/484` test files / `2,943/2,943` tests `26.1 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main@cd2628377` merged): full browser `env -u CI pnpm check` executed on the final PR head (`pnpm check passed on <short sha>` recorded on PR #6963).
