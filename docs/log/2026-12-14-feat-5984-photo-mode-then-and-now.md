# Session Log: Photo Mode "Then and Now" viewpoints & wipe comparator (#5984)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-4-hydrogen (render-taa)]`
- **Issue:** `#5984`

## Diagnosis & Precision Findings

- Inspected `apps/web/src/postcard/png-meta.ts`, `apps/web/src/world.ts` (`addressFromView` / `placeFromAddress`), and `packages/address/src/address.ts` (`formatAddress`):
  - `formatAddress` quantizes `(x, y)` to `1e-3 km` (`1 m` steps, up to `+/- 0.5 m` position quantization drift), quantizes `[yawDeg, pitchDeg]` to `0.1 deg` (`+/- 0.05 deg`, causing `~1-2 px` framing drift at `80 deg` FOV), and omits `alt`, `fovDeg`, `aspect`, `mode`, and `t` (when `ringNowS` is present).
  - Documented this quantization gap in `apps/web/src/postcard/png-meta.test.ts`, proving a canonical share URL alone is insufficient for sub-pixel alignment.
- Checked `packages/render/src/sky/geometry.ts` & `packages/render/src/sky-rainbow/model.ts`: Arcward uses vertical FOV (`tanHalfY = tan(fovRad * 0.5)`, `tanHalfX = tanHalfY * aspect`), so portrait/landscape aspect shifts must account for BOTH `fovDeg` and `aspect` rather than naively matching pixels on only one axis.

## Changes

- **`apps/web/src/photo-mode/viewpoints-store.ts`**: Versioned (`v: 1`) per-ring `localStorage` store (`arcward.photo-viewpoints.v1:<ringKey>`) storing canonical ring identity (`name`, `seed`, `ends`, `circumferenceM`, `widthM`), generator & major version lineage, full IEEE-754 `pos`/`look`/`fovDeg`/`aspect`/`mode`/`captureTimeS`/`dayFraction`, share URL, immutable captured `imageDataUrl`, and byte metrics (`imageBytes`, `storedBytes`). Includes `v: 0` legacy migration, safe `imageMissing` / invalid-URL handling, incompatible-ring / incompatible-generator detection, quota (`QuotaExceededError`) protection preserving existing records, and single/ring deletion.
- **`apps/web/src/photo-mode/then-and-now.ts`**: Pure `computePoseAlignmentDrift`, `computeCaptureFovForAspectMatch`, `computeAspectAlignmentCrops`, `projectAlignedLandmarkUv` (`< 0.01 px` analytical drift across landscape <-> portrait changes), eager-cleanup `defaultFrameDataUrlEncoder` (clears temporary `<canvas>` dimensions cleanly), and `runThenAndNowComparison` (restores camera + FOV at **current** ring time without ever sending `setTime`, checks terrain/displacement accessibility, captures one aspect-matched settled frame, never overwrites original photo or runs a continuous second renderer, and restores prior camera/mode/FOV on exit).
- **`apps/web/src/photo-mode/compare-ui.ts` & `apps/web/src/photo-mode/hud-css.ts`**: Safe-DOM (`0` `innerHTML`, forced-colors & reduced-motion compliant) before/after wipe comparator modal supporting pointer/touch drag, `ArrowLeft`/`ArrowRight` (+ `Shift` fine step, `Home`/`End`), `Show Then / Show Now` toggle (`Space`/`KeyT`), `Escape` teardown (clearing image `src` and listeners), and fallback explanation view when comparison is unavailable. Extracted `PHOTO_MODE_HUD_CSS` + `PHOTO_COMPARE_CSS` into `hud-css.ts` (`552` LOC) to keep `ui.ts` (`416` LOC) and `compare-ui.ts` (`419` LOC) well below `600` LOC.
- **`apps/web/src/photo-mode/viewpoints-workflow.ts`, `apps/web/src/photo-mode/ui.ts`, `apps/web/src/photo-mode/boot.ts`**: Added deliberate `Save this viewpoint` button and `Saved Viewpoints` shelf (`Compare` / `Inspect` / `Delete`), `saveViewpoint`, `compareViewpoint`, `closeComparison`, and `deleteViewpoint` controller APIs, and kept ordinary `Save Postcard PNG` export working unchanged (`boot.ts` remains `<= 585` LOC; zero capture work when unused; avoided touching Node's `localStorage` stub when `window` is undefined).
- **`apps/web/src/save-registry/stores.ts`**: Registered `photo-viewpoints` (`arcward.photo-viewpoints.v1:`) after `PR #5995` landed (`maxRecordBytes: 2 MiB`, per-ring retention up to `12` viewpoints, user-deletable per item or via clear browser data).
- **Tests**:
  - `apps/web/src/postcard/png-meta.test.ts`: URL metadata quantization drift vs full viewpoint alignment test.
  - `apps/web/src/photo-mode/then-and-now.test.ts`: Landscape <-> portrait landmark alignment (`< 0.01 px` analytical UV drift), zero unused captures, `QuotaExceededError`, missing image, legacy `v: 0` metadata, incompatible generator/version, cross-ring block, terrain displacement / inaccessible fallback, failed recapture safety, touch/arrow/toggle/Escape & reload persistence, deletion, and zero leaked releases/listeners.
  - `apps/web/src/photo-mode/photo-mode.browser.test.ts`: Real Chromium canvas capture + portrait/landscape wipe comparator + Escape camera restore + delete test (pending `[chromium-slot]`).

## Verification

- `pnpm --filter @arcward/web exec biome check --write src/photo-mode/ src/postcard/png-meta.test.ts src/save-registry/stores.ts`: passed (`0` errors/warnings).
- `pnpm --filter @arcward/web run typecheck`: passed (`tsconfig.json` + `tsconfig.node.json`).
- Targeted Node tests (`src/photo-mode/photo-mode.test.ts`, `src/photo-mode/then-and-now.test.ts`, `src/postcard/png-meta.test.ts`, `src/save-registry/stores.test.ts`, `src/flags/defer-slice-2c.test.ts`): `5/5` files (`28/28` tests) passed.
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: pending run on commit.
