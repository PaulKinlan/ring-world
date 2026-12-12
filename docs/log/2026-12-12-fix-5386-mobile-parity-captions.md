# 2026-12-12 — Fix #5386: Stabilize Laptop Parity Test Against Async `audio-captions`

- **Issue:** #5386 (`test(web/mobile): laptop parity test flakes when async audio-captions banner appears mid-settle`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5386-mobile-parity-captions`

## Root Cause

After `#5224` (minimal default HUD), `audio-soundscape` sets `showControls = false` on bare `/`, so `[data-panel="audio-captions"]` starts hidden (`display: none`) and only becomes visible transiently when an async ambient soundscape/audio-director cue arrives (then hides again after `CAPTION_TTL_MS`). In `apps/web/src/mobile/integration.browser.test.ts`, comparing `now` vs `main` via `overlayLayout()` flaked (`"hidden"` vs `"460,704 364"`) whenever a cue fired on only one of the two loads during the 2-frame settle window.

## Changes

- `apps/web/src/mobile/integration.browser.test.ts`:
  - Excluded transient `audio-captions` visibility from `overlayLayout()` so async ambient cue arrival cannot perturb either the layout-settle loop or the `now` vs `main` parity snapshot.
  - Added a deterministic `audioCaptionsAnchor` check (`position:bottom` from `getComputedStyle`) to `laptopPage()` so laptop CSS anchoring of `[data-panel="audio-captions"]` is still verified identical between `now` and `main` regardless of whether a cue fired.

## Verification

- `CI=true pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mobile/integration.browser.test.ts`
- `CI=true pnpm check` on final commit before marking PR ready.
