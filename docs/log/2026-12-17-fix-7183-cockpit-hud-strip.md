# 2026-12-17 — Screen-space chase-view cockpit HUD strip replacing blocking 3D billboard (#7183)

- **Branch:** `antigravity/fix-7183-cockpit-hud-strip`
- **Issue:** #7183
- **Decision:** [2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md](../decisions/2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md)

## Root Cause

1. `apps/web/src/world-screens/cockpit/pose.ts` placed the 3D cockpit quad at `forwardM = 0.72 m` (1st-person handlebar distance), while `apps/web/src/models/packer.ts` placed the 3D Flycycle at `forwardM = 5.5 m` (3rd-person chase view). The opaque quad hovered directly between the camera and the tail of the bike, covering ~40% of the screen.
2. `apps/web/src/world-screens/cockpit/controller.ts` computed world-space panel coordinates on the main thread from sim `view` ticks, quantized coordinates to `0.01 m` (`toFixed(2)`), and posted them asynchronously to the render worker while the render worker interpolated the camera at 60–120 Hz — causing severe visual jitter at `0.72 m`.

## Changes

- Added `viewMode: 'chase' | 'first-person'` (default `'chase'`) to `WorldScreenCockpitOptions` and `setViewMode()` / `getViewMode()` on `WorldScreenCockpitController`.
- In `'chase'` mode (default for Flycycle & Ship), the controller mounts a compact, glassmorphic screen-space bottom flight instrument strip (`data-presentation="hud-strip"`) directly in the DOM (`z-index: var(--aw-z-hud-pill, 15)`, `pointer-events: none`), publishes zero 3D world-screen quads (`getScreenDescs() === []`), and avoids canvas capture / worker texture uploads entirely.
- Added numeric `pitchDeg` and `bankDeg` to `CockpitViewModel` and a live rotating bank-angle indicator bar (`[data-field="bank-bar"]`) in the HUD strip.
- Preserved Clean View (all 5 selectors), captions/toast vertical yield, mobile narrow-viewport compaction, `prefers-reduced-motion`, and `forced-colors` parity.
- Kept the 3D `world-screen` console presentation available when `viewMode: 'first-person'` is explicitly selected for a future 1st-person interior cockpit camera.
- Updated Chromium browser tests in `apps/web/src/world-screens/cockpit/cockpit.browser.test.ts`.
