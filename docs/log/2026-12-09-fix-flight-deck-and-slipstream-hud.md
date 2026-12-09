# 2026-12-09 — Fix Flight Telemetry Deck & Craft Slipstream Live HUD Overlaps

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-flight-deck-and-slipstream-hud`
- **Scope:** `apps/web/src/flight-deck/{ui.ts,telemetry.ts,flight-deck.test.ts}`, `apps/web/src/craft-slipstream/{boot.ts,slipstream.test.ts}`, `docs/log/2026-12-09-fix-flight-deck-and-slipstream-hud.md`

## Problems Observed Live on Chrome Apple Metal 3 (`origin/main@f43a495b`)

Auditing newly merged `?flags=flight-deck` (`#2346`) and `?flags=craft-slipstream` (`#2345`) alongside `?flags=models,craft` on live Chrome Apple Metal 3 (`1440×900` & `1280×720`) surfaced three concrete defects:

1. **Flight Telemetry Deck full-height left HUD collision (`flight-deck/ui.ts`):** `root` had `className = 'aw-ui aw-flight-deck'`, so `@arcward/ui`'s `.aw-ui { position: fixed; inset: 0; }` forced the deck to stretch full-height along the left edge (`338×900`), burying `RING`, `controls-hint`, `TIME`, and `Walk/Fly` (`4` overlaps!) while injecting a global `html.aw-clean .aw-ui { display: none; }` rule.
2. **Stale sea-level `"Vacuum regime"` status (`flight-deck/{telemetry,ui}.ts`):** Unmounted `tier: 'none'` craft telemetry reports `airDensity: 0`, which `computeFlightDeckTelemetry()` treated as true vacuum at sea level (`338 m MSL`), and `ui.ts:update()` lacked an `else` branch to clear the status line once the craft mounted and returned to `'nominal'` or `'boost'` in `1.14 atm` air.
3. **Craft Slipstream pill centered over horizon (`craft-slipstream/boot.ts`):** `.aw-cs-hud` hardcoded `top: 276px; left: 50%`, floating directly in the middle of the horizon right above the craft canopy.

## Changes Made

1. **`apps/web/src/flight-deck/ui.ts`:**
   - Removed the conflicting `aw-ui` class from `root` (now `className = 'aw-flight-deck'`, `data-panel="flight-deck"`) and scoped Clean View CSS strictly to `.aw-flight-deck`.
   - Positioned `.aw-flight-deck` at bottom-center (`left: 50%; bottom: 12px; transform: translateX(-50%); width: min(368px, calc(100vw - 32px)); max-height: calc(100vh - 108px)`) with a crisp aspect-preserving centered ADI (`max-width: 220px; margin: 0 auto 6px`).
   - Added `'boost'` and `'nominal'` status updates in `update()` so returning from `'vacuum'`/`'stall'`/`'overspeed'` clears stale alerts cleanly.
2. **`apps/web/src/flight-deck/telemetry.ts`:**
   - Ignored zeroed `airDensity` on unmounted `tier === 'none'` craft payloads, falling back to the ring's computed atmospheric density while preserving true vacuum detection when mounted or on vacuum rings.
3. **`apps/web/src/craft-slipstream/boot.ts`:**
   - Moved `.aw-cs-hud` from `top: 276px` to `top: 60px` (tucked cleanly beneath `COMPASS`) and added `data-panel="craft-slipstream"`.
4. **Tests:** Updated `flight-deck.test.ts` & `slipstream.test.ts` to pin all fixes.

## Verification

- `node tools/check/src/cli.ts` — PASS (all 13 checks incl. `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/flight-deck/ apps/web/src/craft-slipstream/` — PASS (`0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit` — PASS (`0` errors)
- `vitest run --root apps/web --project node src/flight-deck/flight-deck.test.ts src/craft-slipstream/slipstream.test.ts` — PASS
- `vite build apps/web` — PASS
- Live Chrome Apple Metal 3 (`1440×900` & `1280×720`, visually inspected): `overlaps: []` across all 10 visible panels, `Slipstream` pill tucked cleanly beneath `COMPASS`, live `Flight Telemetry Deck` status transitions cleanly (`Flight telemetry deck open` -> `Boost active (243 m/s, capacitor 58%)`), `err = 0`.
