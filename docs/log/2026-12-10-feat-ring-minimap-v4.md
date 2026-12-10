# 2026-12-10 — Ring Mini-Map v4: Option B Land/Glass Sector Shading, Live M3/M4/M5 Tactical Pins & Hygiene Parity

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-ring-minimap-v4`
**Owned files:** `apps/web/src/ring-minimap/**`, `docs/log/2026-12-10-feat-ring-minimap-v4.md`

## What changed

1. **Pure M3/M4/M5 Tactical Pin Engine (`apps/web/src/ring-minimap/pins.ts`):**
   - Added pure zero-DOM parsers, SVG `0..160` radial/orbital projection (`projectTacticalPinToSvg`), 15-second TTL pruning (`MINIMAP_FAUNA_CALL_TTL_MS = 15_000`), bounded upsert (`MAX_MINIMAP_TACTICAL_PINS = 12`), and compact pin-summary formatting (`formatMinimapPinsSummary`).
   - Supports passive tactical pins from four world events:
     - `arcward:building-enclosure` (`shelter`)
     - `arcward:gear-beacon-deployed` (`beacon`)
     - `arcward:fauna-call` (`fauna`, strict `15 s` TTL expiry)
     - `arcward:transit-relay-repaired` (`transit`)
2. **Option B Radial Land vs. Glass Sector Shading & Tactical Pin SVG Layer (`apps/web/src/ring-minimap/diagram.ts`):**
   - Added `buildSectorWedgePathD(cx, cy, radius, startRad, endRad)` and `<g data-layer="strip-shading">` inside the minimap SVG, shading alternating Land Strips (`data-strip-sector="land"`) and 60° transparent glass window bays (`data-strip-sector="window"` with dashed glass-bay outlines) for both even (`bands: 6`) and odd (`bands: 3`) O'Neill Option B cylinders, while hiding cleanly on Open Ringworlds and continuous Option A cylinders.
   - Added `<g data-layer="tactical-pins">` rendered without `innerHTML` using `<circle data-tactical-pin="<kind>" data-pin-id="<id>">` + `<title>` tooltips.
   - Hardened `isRingMinimapCleanViewActive(doc)` to detect `body.aw-clean` alongside `html.aw-clean` and `.aw-ui.aw-clean`.
3. **Passive Event Wiring, Clock Seam & Accessibility/CSS Hygiene (`apps/web/src/ring-minimap/boot.ts`):**
   - Wired passive `doc` + `win` listeners for all four `MINIMAP_TACTICAL_EVENTS` with `WeakSet<Event>` `doc -> win` deduplication so bubbling document events are processed once while non-bubbling document or window events are still captured.
   - Added injectable `opts.nowMs?: () => number` clock seam (default `Date.now()`, zero raw `performance.now()`), `tacticalPins()` controller getter, and one conditional `.aw-rm-pins-summary` (`data-minimap-pins-summary="true"`, `hidden` when zero pins) inside `.aw-rm-card`.
   - Clears pins cleanly on `onRingChange` and detaches all `doc`/`win` listeners and pins in idempotent `stop()`.
   - Added `body.aw-clean .aw-rm-root` Clean View CSS rule and `@media (forced-colors: active)` parity for `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), `[aria-pressed="true"]:focus-visible` (`Highlight`/`HighlightText`), and `color: inherit` inner labels with zero `!important`.
4. **Tests (`ring-minimap.test.ts`, `ring-minimap.browser.test.ts`):**
   - Added deterministic Node unit tests and real Chromium DOM/SVG/WCAG contrast tests verifying Option B even `6`/odd `3` sector shading, all four tactical pin events, `doc -> win` `WeakSet` dedup, `15 s` fauna TTL expiry, `onRingChange` reset, `body.aw-clean` Clean View hide, forced-colors CSS parity, and full `stop()` detach.

## Verification

- `pnpm exec biome check apps/web/src/ring-minimap/` — 0 errors / 0 warnings.
- `node tools/check/src/cli.ts` — 17/17 repo checks PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/ring-minimap/ring-minimap.test.ts src/skeleton/bundle-diet.test.ts` — 14/14 PASS (11/11 `ring-minimap.test.ts`, 3/3 `bundle-diet.test.ts`).
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `src/ring-minimap/ring-minimap.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
