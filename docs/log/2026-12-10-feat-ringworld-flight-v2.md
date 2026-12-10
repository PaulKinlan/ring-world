# 2026-12-10 — Ringworld Flight v2: Passive Craft Envelope Telemetry, O'Neill <= 0.85 R Ceiling Guard & 24-Generator Flight Readiness

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-ringworld-flight-v2`
- **Issue Refs:** `Refs #331`, `Refs #2219`, `Refs #1411`

## What changed

Strictly inside `apps/web/src/ringworld-flight/**` (zero edits to `apps/web/src/flags/ringworld-flight.ts`, `packages/core`, `pnpm-lock.yaml`, or other modules; preserves all 24 default bundle flags, 13 optional overlay tools, zero-cost bare `/`, and 0 px HUD overlap on `1440×900`):

1. **Pure Zero-DOM Flight Envelope & 24-Generator Readiness Module (`envelope.ts`):**
   - Added `RINGWORLD_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope'`, `RINGWORLD_FLIGHT_ONEILL_CEILING_FRAC = 0.85`, `sanitizeRingworldFlightEnvelope()`, and `formatRingworldFlightRegime()` matching merged `#3410`'s `CraftFlightEnvelopeDetail` contract with zero cross-module coupling.
   - Added `resolveRingworldFlightBandPairs()` (normalizing both even `bands: 6` and odd `bands: 3` O'Neill Option B cylinders -> `3L+3W`), `resolveRingworldFlightCeilingM()` (`<= Math.floor(0.85 * R)`), `resolveRingworldFlightGeneratorReadiness()` across all **24** live `@arcward/worldgen` generators (including `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, plus future fallback), and `resolveRingworldFlightHabitatStatus()`.
2. **In-Drawer Live Flight Envelope & Habitat Readiness Card (`tools-dock.ts`, `boot.ts`):**
   - Mounted `.aw-rf-envelope` strictly inside the existing `Flight Tools` `<dialog>` (**zero new floating HUD pills**, **0 px overlap**).
   - Attached passive `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listener on `arcward:craft-flight-envelope`, wired `app.onRingChange` -> `hud.setRingSpec(update.spec)` (resetting stale envelope telemetry on ring swap), and detached every listener cleanly in `stop()`.
3. **Clean View, Capture-Phase Escape/IME/Modal & Forced-Colors Hardening (`tools-dock.ts`):**
   - Added explicit `body.aw-clean .aw-rf-dock` alongside `html.aw-clean` / `.aw-clean` / `body:has(.aw-ui.aw-clean)`.
   - Hardened capture-phase `Escape` against `defaultPrevented`, `repeat`, `isComposing`, `keyCode === 229`, and stacked modal `<dialog open>` overlays (`hasOtherOpenDialog`).
   - Hardened `@media (forced-colors: active)` specificity for `.aw-rf-envelope`, `.aw-rf-envelope-badge`, `.aw-rf-count`, and `:disabled` controls (`ButtonFace`/`GrayText`, zero `!important`).

## Verification

- `./node_modules/.bin/biome check apps/web/src/ringworld-flight/`: 6 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root apps/web src/ringworld-flight/ringworld-flight.test.ts src/skeleton/bundle-diet.test.ts`: 2/2 files, 11/11 PASS
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/ringworld-flight/ringworld-flight.browser.test.ts`: 1/1 file, 3/3 PASS (real Chromium `1440×900`, 0 pairwise HUD overlaps verified)
- `./node_modules/.bin/vite build apps/web`: clean production build
