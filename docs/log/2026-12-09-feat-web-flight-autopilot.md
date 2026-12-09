# 2026-12-09 — Live Terrain-Following Cruise & O'Neill Corridor Autopilot UI (`?flags=flight-autopilot`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-web-flight-autopilot`

## What was built

Added the opt-in `?flags=flight-autopilot` live autopilot control UI in `@arcward/web`, wired directly to `@arcward/sim`'s deterministic `stepFlightAutopilot` engine (landed in PR `#2764`):

1. **Cold-Boot-Diet-Safe Thin Flag (`apps/web/src/flags/flight-autopilot.ts`):**
   - Zero static value imports of heavy workspace packages (verified by `bundle-diet.test.ts`); lazy-loads `../flight-autopilot/boot.ts` only when `?flags=flight-autopilot` is enabled, with idempotent stop teardown.
2. **Deterministic Autopilot Session Model & Guards (`apps/web/src/flight-autopilot/model.ts`):**
   - 5 flight modes powered by `stepFlightAutopilot`:
     - `Off` (manual flight control)
     - `Low Skim (35 m)` (`45 m/s`, terrain-hugging valley & coastline flight with forward cliff avoidance)
     - `Scenic Cruise (240 m)` (`85 m/s`, balanced mid-altitude terrain-following tour)
     - `Horizon Cruise (900 m)` (`180 m/s`, high-speed panoramic cruise)
     - `Orbit Here` (`65 m/s`, smooth circular CCW sightseeing loiter around captured position)
   - Wrap-safe `(ts0, s, u, h)` integration via `absS`, `floorMod`, and `normalisePos`, ground-floor & cylinder-ceiling clamping, O'Neill Option B `supportsLandStripGuard(spec)` detection (`ends === 'caps' && bands >= 2`), collision-free `Alt+Shift+=` (`Equal`) hotkey guard, `WASD`/Arrow manual override detector, and `8 px` pointer-drag yield guard.
3. **Accessible Zero-Overlap HUD & Dialog Controller (`apps/web/src/flight-autopilot/boot.ts`):**
   - Guaranteed `0 px` HUD overlap left-rail dock at `position: fixed; left: 14px; top: 374px;` (cleanly between `expedition-journal` `326..356` and `fast-travel` `432..468` / `TIME` `616+`).
   - Native `<dialog>` control panel with `aria-pressed` mode cards, conditional O'Neill Option B `Stay on Land Strip` `role="switch"` toggle, live telemetry bar (`AGL`, `Alt`, `Speed`, `HDG`, active safety guards), inline quick-Stop button when engaged, and `role="status" aria-live="polite"` announcements.
   - Auto-switches to `fly` mode on engage (`setMode: 'fly'`), lazily resolves `@arcward/worldgen`'s `ringContext(spec)` / `heightAt` terrain sampler, and yields immediately on manual `WASD`/arrows, canvas pointer-drag (`>= 8 px`), capture-phase `Escape`, `onRingChange`, or `stop()`.
   - WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `#5106`-clean CSS (`html.aw-clean` + `body:has(.aw-ui.aw-clean)` hide, zero `.aw-ui[hidden]`, zero `innerHTML`), ref-counted `<style>`, and full idempotent `stop()`.
4. **Tests (`apps/web/src/flight-autopilot/flight-autopilot.test.ts` & `flight-autopilot.browser.test.ts`):**
   - Node unit/integration tests + real Chromium `chromium-isolated` DOM test.

## Verification

- `node tools/check/src/cli.ts`: **PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `determinism`, `exports`)**
- `./node_modules/.bin/biome check apps/web/src/flags/flight-autopilot.ts apps/web/src/flight-autopilot/`: **PASS (5 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/flight-autopilot/flight-autopilot.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (4/4 files, 18/18 tests, `845 ms`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts`: **PASS (1/1 file, 1/1 test, `21 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,579` modules, `1.87 s`)**
