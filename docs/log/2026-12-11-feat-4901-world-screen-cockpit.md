# 2026-12-11 feat-4901-world-screen-cockpit

Tool: Antigravity (`gemini-4-neon-high`), swarm worker `light`. Task `web-world-screen-cockpit`
(issue #4901, design 44: Screens in the world, `?flags=world-screens`).

## What I built

Craft-mounted cockpit panel (`apps/web/src/world-screens/cockpit/**`) for the Flycycle and the Ship,
staged cleanly in parallel while `PR #5181` (`#4899` `web-world-screen-atlas`) drains `[chromium-slot]`:

- `pose.ts`:
  - `isCockpitCraft(craft)`: true only when `craft.mounted === true` and `tier === 'flycycle' | 'ship'`.
  - `COCKPIT_PLACEMENT_BY_CRAFT`: distinct per-craft console placement — compact handlebar console
    for Flycycle (`0.34 m × 0.17 m`, `0.72 m` forward, `0.22 m` down, `+0.24 rad` tilt) and wider
    aerospace glass dash for Ship (`0.56 m × 0.24 m`, `0.96 m` forward, `0.34 m` down, `+0.24 rad` tilt).
  - `computeCockpitPanelPose(spec, viewPos, look, tier)`: anchors the panel in Arcward's `(s, u, h)`
    local frame facing back toward the pilot's eyes.
- `model.ts`:
  - `buildCockpitViewModel(input)`: consumes `computeFlightDeckTelemetry`, `formatCompassCardinal`,
    `formatSigned` (`apps/web/src/flight-deck/telemetry.ts`) and `safeSignedDeltaS`, `formatDistanceM`,
    `formatEtaS`, `cardinalForDeg` (`apps/web/src/waypoints/model.ts`) so Speed, Height, Heading,
    and Next Waypoint match the existing Flight Deck / Craft HUD verbatim with zero new instruments.
  - `COCKPIT_REFRESH_HZ = 10` (`COCKPIT_REFRESH_MS = 100`) and `cockpitSignature(vm)` to throttle
    repaints cleanly.
- `view.ts`:
  - Ordinary semantic HTML (`<section class="aw-ws-cockpit" data-craft="flycycle|ship">`) with
    4 instrument cards (`Speed`, `Height`, `Heading`, `Next Waypoint`), zero `innerHTML`, and
    ref-counted CSS (`aw-ws-cockpit-styles`) supporting Clean View (`.aw-clean`),
    `@media (forced-colors: active)`, and `@media (prefers-reduced-motion: reduce)`.
- `controller.ts`:
  - `createWorldScreenCockpitController(options)`: subscribes to `subscribeCraftTelemetry`
    (`apps/web/src/craft/bridge.ts`) and `app.sim.on('atlas', ...)` for own waypoints.
  - Mounts `createWorldScreen({ id: 'cockpit', widthPx: 512, heightPx: 256, autoOpenPanel: false })`
    so the existing HUD readouts remain available as the fallback when HTML-in-canvas is absent.
  - Updates pose per frame and text at 10 Hz (`COCKPIT_REFRESH_MS = 100`), streams transferred frames
    via `onUploadFrame` / `renderPort`, and removes the screen, DOM, and styles immediately when
    leaving the craft (`none`, `suit`, or `mounted: false`) or on `stop()`.

## Measurements

- `cockpit.test.ts` (`measureBudget`, 100 runs, `amber-hollow` small ring):
  **`0.0058 ms` per update** (`computeCockpitPanelPose` + `buildCockpitViewModel`, runner factor
  `2.53`, budget `0.3 ms`).

## Tests

- `cockpit.test.ts` (4 Node tests): Flycycle/Ship activation guard; exact Flight Deck HUD readout
  parity for Speed, Height, Heading, and Next Waypoint; distinct Flycycle vs Ship placement verified
  against `@arcward/render` `hitWorldScreen`; CPU budget measurement.
- `cockpit.browser.test.ts` (2 Chromium DOM tests): zero DOM on foot/suit, Flycycle mount + 10 Hz
  throttle + HUD value parity + no unsolicited fallback overlay, live switch to Ship placement,
  and immediate removal of screen/DOM/styles on leaving the craft; `attachWorldScreens` boot wiring,
  craft mount/dismount lifecycle, and clean `stop()` teardown.

## Wired into `apps/web/src/world-screens/boot.ts` (post-`PR #5197`)

- `boot.ts`: wires `createWorldScreenCockpitController` alongside `atlas` and `transit-board`,
  multiplexing all three screen lists into one `setScreens` payload on `renderPort` so none
  overwrites `latestScreens` in `render-bridge.ts`; drives per-frame camera-relative pose updates
  via `scheduleLoop()` strictly while the cockpit is active (zero rAF when on foot/unmounted) and
  disposes cleanly on `stop()`.
- `apps/web/src/flags/web-world-screen-atlas.ts` + `README.md` (`flags:doc`): updated `world-screens`
  `turnsOn` copy to list the hand-held atlas tablet, station departures boards, and Flycycle/Ship
  cockpit panels.

## Live Metal-3 verification & screenshots (Flycycle & Ship)

Captured from production `apps/web/dist` served over COOP/COEP in headless Chromium 159 (Apple Metal 3,
`1280×720`, `/r/amber-hollow?t=0.45&flags=world-screens,craft,no-first-light,no-weather,no-weather-precip`):

- **Flycycle cockpit (`cockpit-flycycle.png`):** `protoSupported: true`, `craft: "flycycle"`,
  `speed: "13.5 m/s"`, `height: "2 m AGL"`, `heading: "337° NW"`, **`errors: 0`** — amber-bezel
  HTML-in-canvas handlebar console anchored solidly over the Flycycle nose, showing all 4 cards
  (`Speed`, `Height`, `Heading`, `Next Waypoint`) matching the Craft HUD verbatim.
- **Ship cockpit (`cockpit-ship.png`):** `protoSupported: true`, `craft: "ship"`,
  `speed: "37.7 m/s"`, `height: "9 m AGL"`, `heading: "337° NW"`, **`errors: 0`** — wider cyan-bezel
  glass dash anchored in front of the Swept Delta Personal Ship matching the Craft HUD verbatim.

![In-world Flycycle cockpit panel](./2026-12-11-feat-4901-world-screen-cockpit/cockpit-flycycle.png)

![In-world Ship cockpit panel](./2026-12-11-feat-4901-world-screen-cockpit/cockpit-ship.png)
