# 2026-12-09 — Flight Autopilot v3 (`?flags=flight-autopilot`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331, Refs #2219`
- **Branch:** `antigravity/feat-flight-autopilot-v3`

## What was built

Upgraded `?flags=flight-autopilot` to **Flight Autopilot v3** strictly inside `apps/web/src/flight-autopilot/**` + session log (zero edits to `apps/web/src/flags/flight-autopilot.ts`, `packages/sim/`, `packages/core`, `packages/ui`, `ringworld-flight/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; `.aw-fa-host` `left: 14px; top: 374px;` preserved byte-for-byte keeping the exact 10 px gap above `.aw-rf-dock` at `top: 422px`):

1. **Wired `#3057` Terrain-Contour AGL Following (`model.ts`, `boot.ts`):**
   - Connected `@arcward/sim`'s `contourFollow` engine directly into `stepAutopilotSession()` and `buildAutopilotTelemetry()`.
   - Added 1-click **Contour Follow** switch (`button[data-fa-contour-toggle="true"]`, `role="switch"`), target AGL chips (`80 m | 140 m | 240 m | 360 m | 500 m`, clamped strictly `<= 0.85 * R` on closed O'Neill cylinders via `clampContourAglM`), and live `[data-fa-contour]` status badge (`Contour · +140 m AGL` / `Contour · Off`).
2. **Wired `#3057` Wrap-Safe Multi-Waypoint Circuit Mode (`model.ts`, `boot.ts`):**
   - Added `'circuit'` preset (`4-Stop Scenic Circuit`) backed by `buildAutopilotScenicCircuit()` across all **18** live `@arcward/worldgen` generators (`FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS`, 100% parity with `listWorldGenerators()`).
   - On O'Neill Option B cylinders (`bands >= 2`, normalizing both even `6` and odd `3` bands -> `3L+3W`), all 4 circuit waypoints sit strictly inside habitable Land Strips (`|u| <= 0.38 * W`, `h <= 0.85 * R`).
   - Added 1-click **`4-Stop Scenic Circuit`** button (`button[data-fa-action="start-circuit"]`), **`Loop`** switch (`button[data-fa-circuit-loop="true"]`), live `[data-fa-circuit-readout]` (`Stop k/4 · Lap N`), and WCAG AAA (`#f8fafc` on `#075985`) 1-click **`Copy Circuit Link`** button (`button[data-fa-action="copy-circuit-link"]`, `opts.copyText` -> Clipboard -> `execCommand` textarea fallback with `finally` removal, `!stopped` guard, polite `aria-live` status, and reset timer cleared in `stop()`).
3. **Hardened Hygiene & Zero-Overlap Bounding-Box Tests (`boot.ts`, `flight-autopilot.test.ts`, `flight-autopilot.browser.test.ts`):**
   - Exported `FLIGHT_AUTOPILOT_CSS` (`#5106`-clean, zero `!important`), hardened capture-phase `Escape` (`defaultPrevented || repeat || isComposing`), preserved zero `innerHTML`, `forced-colors: active`, `prefers-reduced-motion`, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check apps/web/src/flight-autopilot/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/flight-autopilot/flight-autopilot.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **PASS (3/3 files, 18/18 tests, 1.05 s)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts`: **PASS (1/1 file, 3/3 tests, 34 ms)** — verifies `0 px` bounding-box overlap with `RING`/`TIME`/`PERFORMANCE` left-rail stack and exact `>= 10 px` gap above `.aw-rf-dock` (`top: 422px`)
- `./node_modules/.bin/vite build apps/web`: **PASS (1,803 modules, 2.43 s)**
