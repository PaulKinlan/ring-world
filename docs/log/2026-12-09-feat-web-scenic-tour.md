# 2026-12-09 — Cinematic Guided Scenic Flyover & Habitat Tour (`?flags=scenic-tour`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-web-scenic-tour`
- **Scope (7 new files strictly inside `apps/web/src/scenic-tour/**`, `apps/web/src/flags/scenic-tour.ts`, and log; zero `packages/core`, `pnpm-lock.yaml`, `flag-hub`, `agent-explorer`, `live-presence`, `ring-atlas`, or `living-explore` edits):**
  - `apps/web/src/scenic-tour/routes.ts` — World-aware deterministic 5-stop route builder (`buildScenicTourRoute`) using `WeakMap`-cached `@arcward/worldgen` terrain heights and wrap-safe ring coordinates:
    - **Open Ringworlds:** *Coastal Bay Glide* → *Highland Overlook* → *River Valley Cascade* → *Dawn Arch Vista* → *High-Altitude Horizon Cruise* (`650 m` AGL).
    - **O'Neill Cylinders (`ends === 'caps'`):** *Land-Strip Valley Floor* → *Window Strip & 45° Mirror* (`bands >= 2`, or *Inner Cylinder Arch* on continuous Option A) → *Axial Microgravity Corridor* (`h = 0.65 * R`) → *End-Cap Spoke Approach* → *Panoramic Cylinder Sweep*.
  - `apps/web/src/scenic-tour/director.ts` — Wrap-safe Catmull-Rom cubic spline camera director (`createScenicTourDirector`, `interpolateTourPose`) across `deltaPosS` circumference wraps with shortest-arc yaw interpolation and calm discrete viewpoint jumps under `prefers-reduced-motion`.
  - `apps/web/src/scenic-tour/boot.ts` — Minimal WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant bottom-center Tour Bar (`Prev | Play/Pause | Stop N/5 · Label | Next | Hide`, `0 px` overlap with `RING`/`COMPASS`/`Share`/`PERFORMANCE`/`PRIVACY`/`mode`/`time`), collision-free **`Alt+Shift+U`** (`KeyU`, avoiding `#2507` `perf-profiler`'s `Alt+Shift+O`) hotkey, capture-phase `Escape` close, instant player take-over on WASD/Arrows/Space/drag/tap/wheel, strict `/w/` AG3 read-only preview guard (zero teleports on shared worlds), `app.onRingChange` live route rebuild, and idempotent `stop()` teardown.
  - `apps/web/src/flags/scenic-tour.ts` — Cold-boot-diet-safe lazy `FeatureFlag` (`?flags=scenic-tour`), zero static heavy-package value imports.
  - `apps/web/src/scenic-tour/{scenic-tour.test.ts,scenic-tour.browser.test.ts}` — Full Node + real Chromium DOM/accessibility verification.

## Verification

- `pnpm exec biome check apps/web/src/scenic-tour/ apps/web/src/flags/scenic-tour.ts`: PASS (`6` files, `0` issues).
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (all `14` repo checks including `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `pnpm --filter @arcward/web exec vitest run --project node src/scenic-tour/scenic-tour.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, 16/16 tests PASS** (`950 ms`, incl. cold-boot bundle diet).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts`: **1/1 file, 1/1 test PASS** (`18 ms`, real Chromium bottom-center layout, WASD/pointer takeover, capture-phase `Escape`, `Alt+Shift+U`, `.aw-clean`, `/w/` AG3 lock, and `stop()` teardown).
- `pnpm --filter @arcward/web build`: PASS (`1,406` modules, `1.24 s`).
