# 2026-12-10 — M4 Live Presence v4: Full M3/M4/M5/M6 Activity Telemetry & Option B `3L+3W` Strip Awareness

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-live-presence-v4-activity-optionb`

## What changed

1. **Full M3/M4/M5/M6 Live Activity Parsers (`apps/web/src/live-presence/activity.ts`, `boot.ts`):**
   - Expanded `COEXPLORER_ACTIVITY_EVENTS` (`4 -> 7` passive `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listeners, reset cleanly on `onRingChange`, detached in `stop()`):
     - Added `TRANSIT_RIDE_EVENT = 'arcward:transit-ride'` (`parseTransitRideActivity`, aligned 1:1 with `TransitRidePanelDetail` / `UiTransitRidePhase` `'boarding' | 'tube-cruise' | 'rim-ascend' | 'rim-cruise' | 'arriving'` -> *Riding Transit*, clearing on `active: false`, `ride: null`, or `phase: 'idle'`).
     - Added `DIG_SALVAGE_YIELD_EVENT = 'arcward:dig-salvage-yield'` (`parseDigSalvageYieldActivity`, aligned 1:1 with `DigSalvageYieldDetail` -> *Excavating*).
     - Added `SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render'` (`parseSystemSpaceActivity`, aligned 1:1 with `SystemSpaceRenderSnapshot` -> *System Space*, clearing on `active !== true`).
     - Upgraded `parseCraftFlightEnvelopeActivity` to align 1:1 with all 5 live `#3410` flight regimes (`'surface-aero'` clears, `'stratosphere-blend'` via `rcsAuthority >= 0.5`, `'exosphere-rcs'` & `'orbital-handoff'` -> *Orbital Ascent*, `'oneill-axial-lowg'` -> *Axial Low-G*).
   - All 7 activity chips render strictly inside the existing `.aw-live-presence__activity` strip inside the roster drawer (zero new floating pills).

2. **O'Neill Option B `3L+3W` Strip Awareness (`apps/web/src/live-presence/{coexplore.ts,boot.ts}`):**
   - Added pure `resolvePresenceOptionBPairCount` (even `6`, odd `3`, defaulted `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on Open Rings & Option A `bands: 1`) and wrap-safe multi-tile `classifyPresenceOneillStrip` (`open-ring` | `option-a-cylinder` | `land-strip` | `window-strip`).
   - Appended the live Option B strip badge (`Land Strip 1/3 (3L+3W)` / `Window Strip 1/3 (3L+3W)`) cleanly inside existing `drawerMetaEl` on O'Neill cylinders and exposed additive `getStripClassification()` on `LivePresenceController`.

3. **Clean View, Passive Lifecycle & Forced-Colors Parity (`apps/web/src/live-presence/boot.ts`):**
   - Added `html.aw-clean .aw-live-presence` for full 4-selector Clean View parity (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-clean`).
   - Added explicit `CanvasText` rules for drawer text/meta/status/rows inside `@media (forced-colors: active)` with zero `!important`.
   - Registered `online`, `offline`, and `visibilitychange` with `{ passive: true }` and `WeakSet<Event>` deduplication.

4. **Tests (`apps/web/src/live-presence/{live-presence.test.ts,live-presence.browser.test.ts}`):**
   - Added Node unit tests pinning all 7 passive M3/M4/M5/M6 activity events, all 5 `#3410` craft regimes, Option B even `6`/odd `3`/defaulted `oneill-banded-v1` + multi-tile `absS` strip classification, Clean View & forced-colors CSS (zero `!important`), `onRingChange` reset, and `stop()` listener teardown.
   - Extended real Chromium `1440×900` browser test to verify all 7 activity chips render inside the existing drawer with WCAG 2.2 AA contrast `>= 4.5:1` and `0 px` HUD overlap against surrounding landmarks.

## Checks & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/live-presence/`: **8 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/live-presence/live-presence.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 14/14 tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/live-presence/live-presence.browser.test.ts`: **1/1 real Chromium `1440×900` PASS (`0 px` overlap)**
- `pnpm --filter @arcward/web exec vite build`: **PASS**
