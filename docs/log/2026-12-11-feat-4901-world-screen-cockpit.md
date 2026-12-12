# 2026-12-11 feat-4901-world-screen-cockpit

Tool: Antigravity (`gemini-4-neon-high`), swarm worker `light`. Task `web-world-screen-cockpit`
(issue #4901, design 44: Screens in the world, `?flags=world-screens`).

## What I built

Craft-mounted cockpit panel (`apps/web/src/world-screens/cockpit/**`) for the Flycycle and the Ship,
staged cleanly in parallel while `PR #5181` (`#4899` `web-world-screen-atlas`) drains `[chromium-slot]`:

- `pose.ts`:
  - `isCockpitCraft(craft)`: true only when `craft.mounted === true` and `tier === 'flycycle' | 'ship'`.
  - `COCKPIT_PLACEMENT_BY_CRAFT`: distinct per-craft console placement — compact handlebar console
    for Flycycle (`0.34 m × 0.17 m`, `0.72 m` forward, `0.30 m` down, `+0.32 rad` tilt) and wider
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
- `cockpit.browser.test.ts` (Chromium DOM test): zero DOM on foot/suit, Flycycle mount + 10 Hz
  throttle + HUD value parity + no unsolicited fallback overlay, live switch to Ship placement,
  and immediate removal of screen/DOM/styles on leaving the craft.

## Next (once PR #5181 lands)

- Merge `origin/main`, wire `createWorldScreenCockpitController` into `apps/web/src/world-screens/boot.ts`
  alongside atlas (and transit board), capture screenshots from both Flycycle and Ship for this log,
  run full `pnpm check` on `[chromium-slot]`, and mark Ready.
