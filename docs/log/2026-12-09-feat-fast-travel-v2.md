# 2026-12-09 — Fast Travel v2: Arrival Altitude Selector, O'Neill Land-Strip Safe Warps & Session Warp History (`?flags=fast-travel`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-fast-travel-v2`

## What was built

Upgraded `?flags=fast-travel` strictly inside `apps/web/src/fast-travel/**` (zero edits to `apps/web/src/flags/fast-travel.ts`, `packages/core`, `packages/sim/`, or other HUD modules; zero new HUD pills; preserved exact `.aw-ft-host` anchor `left: 14px; top: 50%` and `Alt+Shift+2` shortcut byte-for-byte):

1. **Arrival Altitude Profile Selector (`model.ts`, `boot.ts`):**
   - Added `FAST_TRAVEL_ARRIVAL_PROFILES` (`Ground Walk`, `Low Cruise 180 m`, `High Soar 750 m`, `Vista 1,800 m`) and pure `applyArrivalProfile()`, safely promoting `Ground Walk` over water to `fly` clearance (`>= 48 m`) and clamping high-altitude arrivals safely below `0.85 * R` inside closed O'Neill cylinders.
   - Rendered as an accessible `role="group"` pill bar (`aria-pressed="true|false"`) inside `dialog.aw-ft-dialog` with polite status announcements.
2. **O'Neill Option B Window-Strip Guard & Quick Land Strip Shortcuts (`model.ts`, `boot.ts`):**
   - Added `resolveOptionBStripCount()` (normalizing both even `bands: 6` and odd `bands: 3` -> `6` alternating `3L+3W` strips), `guardOneillWarpTarget()` (detecting glass Window Strip targets and nudging them cleanly onto the nearest habitable Land Strip with a polite `aria-live="polite"` notice), and `buildOneillLandStripShortcuts()` rendering 1-click **Land Strip 1/3, 2/3, 3/3** jump cards on closed Option B cylinders (cleanly hidden on open rings / Option A).
3. **Session Warp History (`Back` / Recent 6 Stops) & Shareable Coordinate Copy (`model.ts`, `boot.ts`):**
   - Added `pushWarpHistory()` (deduping consecutive stops within `5 m` and capping at `FAST_TRAVEL_MAX_HISTORY = 6`), `warpBack()`, **Back** and **Copy Coords** header buttons, and a **Recent Warp History** list with per-stop **Return** and canonical **Copy Link** buttons (`buildBookmarkShareUrl`).
   - Preserved WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and full idempotent `stop()` teardown.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `./node_modules/.bin/biome check apps/web/src/fast-travel/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/fast-travel/fast-travel.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (4/4 files, 20/20 tests)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/fast-travel/fast-travel.browser.test.ts`: **PASS (1/1 file, 1/1 test)**
- `./node_modules/.bin/vite build apps/web`: **PASS**
