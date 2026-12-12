# 2026-12-11 feat-4900-world-screen-transit-board

Tool: Antigravity (`gemini-4-neon-high`), swarm worker `light`. Task `web-world-screen-transit-board`
(issue #4900, design 44: Screens in the world, `?flags=world-screens` + `?flags=transit`).

## What I built

Departures boards placed at transit stations in view (`apps/web/src/world-screens/transit-board/**`),
staged cleanly in parallel while `PR #5181` (`#4899` `web-world-screen-atlas`) drains `[chromium-slot]`:

- `pose.ts`:
  - `selectVisibleStations(ctx, viewPos, maxDistanceM, maxBoards)`: finds transit stations within
    `120 m` (capped at `4` nearest so `MAX_WORLD_SCREENS = 8` keeps headroom for the atlas and cockpit).
    Returns `[]` when no station is in view ("no station, no board").
  - `computeTransitBoardPose(spec, station, viewPos)`: places an upright `2.4 m × 1.5 m` departures
    board at `2.15 m` centre height, offset `3.0 m` laterally toward the ring centreline so it stands
    beside the platform facing back across it (`yawRad = ±π/2`, `pitchRad = 0`).
  - `buildTransitBoardRay(...)`: survey/pointer ray matching `@arcward/render`'s `hitWorldScreen`.
- `model.ts`:
  - `buildTransitBoardViewModel(spec, station, detail, timeS, relayStage?)`: reads live station routes
    from `TRANSIT_RIDE_EVENT` (`TransitRidePanelDetail`) and live corridor headway/boarding cadence from
    `sampleWebTransitTimetableInto` (`apps/web/src/transit/relay-bridge.ts`). Shows up to 6
    destinations sorted by status and distance (excluding the origin station), using generated station
    names only (never player free text).
  - `buildBoardActionDetail(stationId, row)`: picking a boardable destination emits the exact
    `{ action: 'board-route', fromId, toId, direction }` payload handled by `apps/web/src/transit/boot.ts`;
    non-boardable rows emit `{ action: 'select-station', stationId: toId }`.
  - `snapshotSignature(vm)`: avoids redundant DOM updates and HTML-in-canvas mip rebuilds.
- `view.ts`:
  - Ordinary semantic HTML (`<section class="aw-ws-transit-board">`, clickable `<button class="aw-ws-tb-row">`
    rows, `role="status" aria-live="polite"` footer). Zero `innerHTML`.
  - Ref-counted stylesheet (`aw-ws-transit-board-styles`) with Clean View hiding (`.aw-clean`),
    `@media (forced-colors: active)`, and `@media (prefers-reduced-motion: reduce)`.
- `controller.ts`:
  - `createWorldScreenTransitBoardController(options)`: strictly dormant when `transitEnabled` is
    `false` (`?flags=transit` absent).
  - Mounts/disposes `createWorldScreen` handles as stations enter/leave range, replays
    `TRANSIT_RIDE_READY_EVENT` on mount, forwards canvas pointer rays via `@arcward/render`
    `hitWorldScreen` -> `screen.pointerAt`, opens the plain-panel fallback for the nearest station
    within `18 m` when HTML-in-canvas is unsupported (and closes on walk-away or dismiss), and
    cleans up all DOM, styles, and listeners on `stop()`.

## Measurements

- `transit-board.test.ts` (`measureBudget`, 50 runs, `amber-hollow` small ring):
  **`0.008 ms` per tick** (`selectVisibleStations` + `computeTransitBoardPose` + `buildTransitBoardViewModel`,
  runner factor `1.99`, budget `0.5 ms`).

## Tests

- `transit-board.test.ts` (4 Node tests): no station -> no board; readable platform pose + `@arcward/render`
  `hitWorldScreen` hit/miss + pointer ray parity; departure rows + `board-route` / `select-station`
  action mapping + timetable formatting; CPU budget (`0.008 ms`).
- `transit-board.browser.test.ts` (4 Chromium DOM tests): dormant when `?flags=transit` is off and
  zero boards when far from stations; end-to-end integration with real `attachTransitBoot` proving
  clicking a departure row starts the live transit ride; canvas pointer ray forwarding, Clean View
  hiding, and clean `stop()` teardown; `attachWorldScreens` multiplex + `transit` flag gating.

## Wired into `apps/web/src/world-screens/boot.ts` (post-`PR #5181`)

- `boot.ts`: attaches `createWorldScreenTransitBoardController` only when `app.flags` includes
  `transit`, multiplexes `atlas` and `transit-board` `setScreens` lists into one merged payload
  before posting to `renderPort` (so neither overwrites `latestScreens` in `render-bridge.ts`),
  forwards `uploadFrame` transfers onto `renderPort`, routes canvas pointer rays to atlas first
  then transit boards, and disposes timers/listeners cleanly on `stop()`.
- `apps/web/src/flags/web-world-screen-atlas.ts` + `README.md` (`flags:doc`): updated `world-screens`
  `turnsOn` description to explicitly note that transit station departures boards require
  `?flags=transit` as well.
- `view.ts`: updated `@media (forced-colors: active)` button rules to use `ButtonFace` /
  `ButtonText` / `GrayText` with matched hover/focus/disabled specificity (`19/19` repo checks pass).

## Live Metal-3 verification & screenshots at a station

Captured from production `apps/web/dist` served over COOP/COEP in headless Chromium 159 (Apple Metal 3,
`1280×720`, `/r/amber-hollow/ben-bes/-184.844,-5.534?t=0.45&look=90,8&flags=world-screens,transit,no-first-light,no-ui-onboarding-and-privacy,no-weather,no-weather-precip`
standing on the platform of `st:0:0` — `Surface Hub LNU (6631 km)`):

- **In-world HTML-in-canvas departures board (`station-board-in-world.png`):** `protoSupported: true`,
  `hasHostCanvas: true`, `boardPresent: true`, `rowCount: 6`, `errors: 0` — crisp perspective-foreshortened
  3D board standing at the station beside the ring hillside and water, showing live routes (`North Rim
  Terminal 14F`, `Surface Hub N20`, `Surface Hub FXF`, `South Rim Terminal BVS`, `Undercroft Vault`) and
  `Rim Express` / countdown badges.
- **Plain-panel fallback (`station-board-fallback.png`, `--disable-blink-features=CanvasDrawElement`):**
  `protoSupported: false`, `hasHostCanvas: false`, `boardPresent: true`, `rowCount: 6`, `errors: 0` —
  opens cleanly on approach when HTML-in-canvas is absent.
- **Close-up DOM render (`station-board-closeup.png`):** verified legible hierarchy, status badges, and
  zero clipping.

![In-world departures board at Surface Hub LNU](./2026-12-11-feat-4900-world-screen-transit-board/station-board-in-world.png)

![Plain-panel fallback at Surface Hub LNU](./2026-12-11-feat-4900-world-screen-transit-board/station-board-fallback.png)

![Departures board close-up](./2026-12-11-feat-4900-world-screen-transit-board/station-board-closeup.png)
