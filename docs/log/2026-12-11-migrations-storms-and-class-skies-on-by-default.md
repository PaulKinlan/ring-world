# Migrations, coupled storms and per-class skies on by default

Date: 2026-12-11. Follows decision `2026-12-11-flags-on-as-much-as-possible`.

## What changed

- `migration-flocks` and `weather-coupled` joined `LIVING_RING_DEFAULT_FLAGS`
  (`apps/web/src/skeleton/wire.ts`). Like the rest of the living ring they are left off a
  low-quality start (phones, `?q=low`, a remembered lighter-graphics choice) and go with
  `?flags=no-living-ring`.
- `class-atmosphere` joined `SKELETON_DEFAULT_FLAGS`. It only changes numbers in the ring
  spec that the page builds (star colour, scattering profile per ring class), so it has no
  per-frame cost and is on at every quality level. `?flags=no-class-atmosphere` gives the
  old sky back.
- The options catalog entry for `weather-coupled` now says default on.
- `live-presence/net-worker.browser.test.ts` fix landed with PR 4984 (it waited for the
  first batch of two avatars, which can carry placeholder ids).

## What was checked

Software GPU in a cloud container, `/r/amber-hollow`, 1280x720: each flag alone and all
together drew a first frame with no page, console or telemetry errors, no new panels and
no new visible controls. No frame-cost numbers can be taken here: `needs-gpu-check`.

## Looked at and left off

Each of these also drew a first frame with no errors, but stays off:

- `transit`, `lore-decoder`, `gear`, `system-space`, `a11y-settings`: each adds a collapsed
  panel to the left HUD column. With all five on at 1440x900 the column overflows and the
  controls hint lands on top of the Time panel. They need a home in the Tools dock (as
  decision `2026-12-11-hud-play-controls-on-the-right` did for the play controls) before
  they can be defaults.
- `ui-atlas-and-waypoints`: already reachable from the Tools dock.
- `options-drawer`: adds six controls and carries its own set of defaults; Paul's card
  (2026-12-11 16:59 UTC) keeps extra HUD tools in the Flags panel.
- `interaction-v2`, `traversal-feel`: change how looking and walking feel; a choice for
  Paul on a real device, not a default to flip unseen.
- `survival`: opt-in by design.
- `four-tier-quality`: needs real-GPU numbers (#4603).
- `offline-cache`: writes up to 32 MiB of browser storage; must be in the save registry
  first.
