# 2026-12-09 — Fix `#3050`: Zero-Overlap `?flags=ringworld-flight` HUD & Collapsed Flight Tools Drawer

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-3050-ringworld-flight-hud`
- **Issue:** Closes `#3050`

## Root Cause

`RINGWORLD_FLIGHT_FLAGS` in `apps/web/src/ringworld-flight/compose.ts` previously enabled 37 flags at boot, including 13 competing HUD-bearing overlays (`flight-deck`, `rim-scanner`, `boost-router`, `sky-patrol`, `flight-trials`, `craft-boost-gates`, `craft-slipstream`, `craft-ghost`, `sky-trails`, `landing-beacons`, `thermal-plumes`, `rim-aurora`, `starwell-beams`) that piled on top of `RING`, `PERFORMANCE`, `Craft`, `Soaring HUD`, and active audio captions at `1440×900`. In addition, bottom-center `.aw-sh-root` (`soaring-hud`) collided with active `.aw-p-audio-captions` and `.aw-toast.aw-show`.

## Changes

Strictly scoped inside `apps/web/src/ringworld-flight/**` (zero edits to `packages/core`, `packages/ui`, `apps/web/src/flags/`, `soaring-hud/`, `flight-autopilot/`, or `pnpm-lock.yaml`; zero bare `/` bundle cost):

1. **[`apps/web/src/ringworld-flight/compose.ts`](../../apps/web/src/ringworld-flight/compose.ts):**
   - Curated `RINGWORLD_FLIGHT_FLAGS` to the **24 zero-overlap flight showcase flags**: 22 zero-HUD / dormant-slot craft physics, 3D models, Niven Ringworld & No Man's Sky aerial spectacles, and spatial audio flags + only 2 clean, collapsed, non-overlapping flight HUD pills (`flight-autopilot` left-rail, `soaring-hud` bottom-center).
   - Exported `RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES` listing the 13 competing HUD-bearing overlays kept out of default boot.
2. **[`apps/web/src/ringworld-flight/tools-dock.ts`](../../apps/web/src/ringworld-flight/tools-dock.ts)** *(new, lazy-loaded only by `boot.ts`)*:
   - Injects a ref-counted, `#5106`-clean `<style id="aw-ringworld-flight-style">` (zero `!important`, zero `.aw-ui[hidden]`) that progressively lifts `.aw-sh-root` cleanly above active `.aw-toast.aw-show` (`68px`), bare `.aw-p-audio-captions` toggle (`64px` / `112px` with toast), 1 live `.aw-cap-pill` (`116px` / `162px` with toast), and 2 live `.aw-cap-pill`s (`152px` / `198px` with toast) — matching `#3053` progressive toast clearance.
   - Mounts a compact collapsed `Flight Tools` pill at `left: 14px; top: 422px;` (10 px below `flight-autopilot`'s `.aw-fa-host` at `top: 374px;`), hidden in Clean View (`.aw-clean`), WCAG 2.2 AA (`>= 8.6:1`), `prefers-reduced-motion`, `forced-colors: active`, zero `innerHTML`.
   - Opens an on-demand native `<dialog>` listing all 13 optional flight overlay tools grouped by category with 1-click `?flags=...` toggle links (`buildFlightOverlayToggleUrl`), capture-phase `Escape` close, and `Copy Flight Link` button; fully cleaned up on idempotent `stop()`.
3. **[`apps/web/src/ringworld-flight/boot.ts`](../../apps/web/src/ringworld-flight/boot.ts):**
   - Wires `mountRingworldFlightHud(...)` into `attachRingworldFlight` and tears it down cleanly on `stop()`.
4. **[`apps/web/src/ringworld-flight/ringworld-flight.test.ts`](../../apps/web/src/ringworld-flight/ringworld-flight.test.ts)** & **[`apps/web/src/ringworld-flight/ringworld-flight.browser.test.ts`](../../apps/web/src/ringworld-flight/ringworld-flight.browser.test.ts)**:
   - Node unit regression locks for all 24 active flags, exclusion of all 13 competing overlays from boot, 1:1 optional tool registry, and `buildFlightOverlayToggleUrl`.
   - Real Chromium bounding-box zero-overlap test across calm boot, active 2-line audio captions, active toast, simultaneous captions + toast, `Flight Tools` dialog interactions, Clean View hiding, and idempotent teardown.

## Verification

- `node tools/check/src/cli.ts`: **16/16 PASS**
- `biome check apps/web/src/ringworld-flight/`: **5 files, 0 errors, 0 warnings**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `vitest run --root apps/web --project node src/ringworld-flight/ringworld-flight.test.ts src/skeleton/bundle-diet.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts`: **4/4 files, 19/19 PASS**
- `vite build apps/web`: **1,776 modules, built in 1.21 s**
