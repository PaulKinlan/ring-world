# 2026-12-09 — Soaring HUD v2 (`?flags=soaring-hud`): O'Neill Effective-Gravity & Ceiling Envelope, Variometer Units Toggle (`m/s | km/h`) & Option B Strip Banner

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-soaring-hud-v2`

## What was built

Upgraded `?flags=soaring-hud` strictly inside `apps/web/src/soaring-hud/**` (zero edits to `apps/web/src/flags/soaring-hud.ts`, `packages/sim/`, `packages/core`, `packages/ui`, or other HUD modules; cold-boot-diet safe; ZERO new HUD pills; preserves exact `.aw-sh-root` `left: 50%; bottom: 14px; transform: translateX(-50%);` anchor & `Alt+Shift+6` shortcut byte-for-byte):

1. **O'Neill Cylinder Flight Envelope Readout (`model.ts`, `boot.ts`):**
   - Shown on closed O'Neill cylinders (`ends === 'caps'`) and cleanly hidden on open rings (`[data-sh-envelope="oneill"]`).
   - Displays live effective spin gravity `g(h)` (`computeOneillFlightEnvelope`, e.g. `0.50 g (4.9 m/s²)`), axial-ceiling headroom (`<= 0.85 * R` with near-ceiling amber alert), and Option B Strip Flight Banner (`Land Strip k/N` vs `Glass Window Strip k/N`, normalizing both even `bands: 6` and odd `bands: 3` specs identically to `3L+3W`).
2. **Speed Units Toggle (`m/s | km/h`) & Flight-Regime Badge (`model.ts`, `boot.ts`):**
   - Adds `role="group"` `m/s | km/h` toggle (`aria-pressed`, `ctrl.speedUnit` / `ctrl.setSpeedUnit()`) updating the variometer pill, readout, range caption, and footer speed in real time.
   - Adds high-contrast flight-regime badge (`Cruising | Climbing | Gliding | Zero-G Axis`, `role="status" aria-live="polite"`, WCAG 2.2 AA `>= 4.5:1`), full `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `./node_modules/.bin/biome check apps/web/src/soaring-hud/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/soaring-hud/soaring-hud.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (4/4 files, 17/17 tests)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`: **PASS (1/1 file, 2/2 tests, `18 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,722` modules, `2.26 s`)**
