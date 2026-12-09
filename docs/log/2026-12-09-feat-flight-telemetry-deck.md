# 2026-12-09 — Ringworld Flight & Boost Cockpit Telemetry Deck (`?flags=flight-deck`, `Alt+Shift+F`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-flight-telemetry-deck`
- **Issue refs:** `Refs #736, #1844`

## What Was Built

Added a strictly isolated, lazy-loaded Flight & Boost Cockpit Telemetry Deck behind `?flags=flight-deck` (OFF on bare `/`, zero edits to existing files):

1. [`apps/web/src/flight-deck/telemetry.ts`](../../apps/web/src/flight-deck/telemetry.ts)
   - Deterministic telemetry computation (`computeFlightDeckTelemetry`, `stepBoostCharge01`, `formatCompassCardinal`, `formatSigned`) using `@arcward/detmath` (`clamp`, `dexp`, `dhypot`, `dsqrt`, `floorMod`) and `@arcward/core` (`deltaPosS`, `normalisePos`, `CraftTelemetry`), with zero banned `Math.*`/`Date`/`**` and `NaN`/`-0` sanitization.
   - Computes airspeed (`m/s`, `km/h`), atmospheric scale height `H = 8500 / g`, air density & troposphere/stratosphere Mach number (`VAC` in vacuum), AGL/MSL altitude + VSI climb rate, heading/pitch/bank angles, exact rotating-frame spinward/anti-spinward `Δg = (2*v_spin*v_s + v_s^2) / (R * g0)`, Coriolis acceleration `2*omega*dv`, boost pulse charge (`0..100%`), and WCAG-labeled envelope states (`nominal`, `boost`, `stall`, `overspeed`, `vacuum`) across Walk / Flycycle / Ship profiles.
2. [`apps/web/src/flight-deck/ui.ts`](../../apps/web/src/flight-deck/ui.ts)
   - `#5106`-clean cockpit drawer with `createElementNS` SVG artificial horizon, pitch ladder, and sliding heading tape (`0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`).
   - Supports `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, discrete `role="status"` `aria-live="polite"` envelope alerts, `:focus-visible`, `forced-colors` `Highlight` outline, `prefers-reduced-motion`, `root` `keydown` `stopPropagation()` passing `Escape` / `Alt+Shift+F` / plain `H`, and complete DOM + `<style>` removal in `destroy()`.
3. [`apps/web/src/flight-deck/boot.ts`](../../apps/web/src/flight-deck/boot.ts) & [`apps/web/src/flags/flight-deck.ts`](../../apps/web/src/flags/flight-deck.ts)
   - Lazy dynamic `import` (OFF on bare `/`, `0` bytes when disabled, `.then(...).catch(...)` reporting to `obs.error`, `if (stopped)` post-async guard).
   - Collision-free `Alt+Shift+F` hotkey guard (`shouldIgnoreFlightDeckHotkey`: `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `doc.activeElement`, `html.aw-clean`, `.aw-ui.aw-clean`, `dialog[open]`, `[aria-modal="true"]:not([hidden])` with `querySelector` fall-through), `rAF` paused while hidden, and live `sim` (`view` / `craft`) & `onRingChange` updates.
4. [`apps/web/src/flight-deck/flight-deck.test.ts`](../../apps/web/src/flight-deck/flight-deck.test.ts)
   - Unit & integration tests (`0` raw `performance.now()`) covering physics parity, CPU budget (`measureBudget`), UI `#5106`/SVG/`stop()` cleanup, and hotkey/flag lifecycle.

## Verification

- `npx biome check --write apps/web/src/flight-deck apps/web/src/flags/flight-deck.ts` -> passed (`Checked 5 files in 45ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/flight-deck/flight-deck.test.ts` -> passed (`1 passed (1)`, `4 passed (4)`, `computeFlightDeckTelemetry=0.00063 ms/call (budget 0.050 ms, factor=2.28)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 740ms`).
- `pnpm --filter @arcward/web exec vitest run --project node` -> `130 passed | 1 failed (131)` (`664 passed | 1 failed (665)`), failing solely on upstream `src/flag-hub/catalog.test.ts:179` (`missing WEB_FLAG_HUB_ENTRIES for flight-deck` due to `6ad7d281`, addressed in Priority #0 `fix-web-flag-hub-autodiscovery`).
