# 2026-12-09 — Flight Autopilot v2 (`?flags=flight-autopilot`): 1-Click Altitude Presets, Cardinal Heading Snaps & Live O'Neill Strip Corridor Readout

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-flight-autopilot-v2`

## What was built

Upgraded `?flags=flight-autopilot` strictly inside `apps/web/src/flight-autopilot/**` (zero edits to `apps/web/src/flags/flight-autopilot.ts`, `packages/sim/`, `packages/core`, or other HUD modules; cold-boot-diet safe; ZERO new HUD pills; preserves `#2843`'s exact `.aw-fa-host` `left: 14px; top: 374px;` anchor and `Alt+Shift+=` shortcut byte-for-byte):

1. **1-Click Altitude Presets (`model.ts`, `boot.ts`):**
   - Adds `Low 180 m`, `Vista 650 m`, `High 1,600 m`, plus cylinder-only **`Axis 0.72 R`** (hidden on open rings, dynamically resolved in meters on closed O'Neill cylinders `ends === 'caps'`).
   - Strictly clamps all cylinder target altitudes and vertical integration to `<= 0.85 * R` (`FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC = 0.85`), auto-engages `'scenic'` fly cruise when clicked from standby, and updates `aria-pressed` + `aria-live="polite"` status.
2. **Cardinal Heading Snaps (`model.ts`, `boot.ts`):**
   - Adds 1-click **`Spinward 0°`**, **`+Rim 90°`**, **`Anti-Spin 180°`**, and **`-Rim 270°`** buttons (`role="group"`, `aria-pressed`) for drift-free ring-circumference and cross-ring cruising, clearing the active snap badge cleanly if an O'Neill end-cap or land-strip guard steers the craft inward.
3. **Live O'Neill Option B Strip Corridor Indicator (`model.ts`, `boot.ts`):**
   - Normalizes both even (`bands: 6`) and odd (`bands: 3`) O'Neill Option B specs consistently to `3L+3W` (`resolveOneillBandPairs` / `resolveOneillStripCorridor`, matching `@arcward/sim`).
   - Renders a live `[data-fa-corridor="readout"]` card inside the existing dialog showing current `Land Strip k/N` vs `Glass Window Strip k/N` badge (WCAG 2.2 AA `>= 9.6:1` contrast), `Option B · 3L+3W` layout tag, and live guard state (`armed`, `steering`, `off`), announcing strip transitions politely via `aria-live="polite"`.
   - Zero `innerHTML`, full `@media (forced-colors: active)` and `@media (prefers-reduced-motion: reduce)` support, `#5106`-clean CSS, capture-phase `Escape`, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `./node_modules/.bin/biome check apps/web/src/flight-autopilot/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/flight-autopilot/flight-autopilot.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (4/4 files, 22/22 tests, `950 ms`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts`: **PASS (1/1 file, 2/2 tests, `22 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,706` modules, `2.31 s`)**
