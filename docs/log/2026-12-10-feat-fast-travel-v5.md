# 2026-12-10 — Fast Travel v5: 24-Generator Curated Destinations, Live Shelter Beacon & Online Relay Jumps, Clean View & Forced-Colors Parity

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-fast-travel-v5`
- **Issue Refs:** `Refs #331`, `Refs #2219`, `Refs #1303`

## What changed

Strictly inside `apps/web/src/fast-travel/**` (zero edits to `apps/web/src/flags/fast-travel.ts`, `packages/core`, `pnpm-lock.yaml`, or other modules; preserves zero-cost bare `/`, zero new floating HUD pills, and `0 px` HUD overlap at `1440×900`):

1. **All 24 Live World Generators Curated (`model.ts`):**
   - Added curated 3-spot destinations and category metadata for the 4 newest live generators (`sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) -> `24` curated generators (`72` scenic destinations) while keeping `listWorldGenerators().length >= 24` and future unknown generators (`25+`) cleanly supported via fallback.
2. **Passive Live Shelter Beacon & Online Transit Relay Destinations (`model.ts`, `boot.ts`):**
   - Added `FAST_TRAVEL_BEACON_EVENT = 'arcward:gear-beacon-deployed'`, `FAST_TRAVEL_RELAY_EVENT = 'arcward:transit-relay-repaired'`, `buildShelterBeaconDestination()`, and `buildOnlineRelayDestination()` with full O'Neill Option B (`bands: 6` & `bands: 3` -> `3L+3W`) Land-Strip snapping (`guardOneillWarpTarget`) and strict `<= Math.floor(0.85 * R)` closed-cylinder ceiling clamping.
   - Attached passive `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listeners surfacing live **"Jump to Shelter Beacon"** and **"Jump to Online Relay"** cards inside the existing Fast Travel `<dialog>` (`[data-ft-section="live-beacons"]`, hidden when empty — zero new floating pills), exposed `liveDestinations` on `FastTravelController`, reset cleanly on `onRingChange`, and detached all listeners in `stop()`.
3. **Clean View, Headless Refcount & Forced-Colors Parity (`boot.ts`):**
   - Added explicit `body.aw-clean .aw-ft-host` alongside `html.aw-clean` / `body:has(.aw-ui.aw-clean)`.
   - Separated `.aw-ft-btn:disabled` / `.aw-ft-chip:disabled` into dedicated `ButtonFace` / `GrayText` (`opacity: 1`) rules under `@media (forced-colors: active)`.
   - Hardened `releaseStyles(doc)` to guard against headless EventTarget `doc` stubs and zero refcounts.

## Verification

- `./node_modules/.bin/biome check apps/web/src/fast-travel/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root apps/web src/fast-travel/fast-travel.test.ts src/skeleton/bundle-diet.test.ts`: 2/2 files, 15/15 PASS
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/fast-travel/fast-travel.browser.test.ts`: 1/1 file, 2/2 PASS (real Chromium `1440×900`, 0 px HUD overlap)
- `./node_modules/.bin/vite build apps/web`: clean production build
