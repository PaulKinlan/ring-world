# Session Log — 2026-12-16 — `web(photo-studio): modularize 1,683-LOC photo-studio/boot.ts`

- **Task:** `#6994` (`Refs #5374`)
- **Branch:** `antigravity/web-photo-studio-boot-split-6994` (`origin/main` @ `e61d387a4`)
- **Author:** `[antigravity worker]`

## What changed

Modularized `apps/web/src/photo-studio/boot.ts` (`1,683` LOC) into cohesive, strictly acyclic submodules under `apps/web/src/photo-studio/boot/`:

- `apps/web/src/photo-studio/boot/types.ts` (`200` LOC): constants (`STYLE_ID`, `PANEL_ID`, `SVG_NS`, `COPY_FEEDBACK_MS`), public interfaces (`PhotoStudioExportResult`, `PhotoStudioController`, `AttachPhotoStudioOptions`), internal DOM/state contracts (`StudioDom`, `StudioMountHandlers`, `PhotoStudioBootState`), `safeCall`, and Escape/Clean-View guards (`isPhotoStudioCleanViewActive`, `shouldHandlePhotoStudioEscape`).
- `apps/web/src/photo-studio/boot/css.ts` (`375` LOC): non-`fixed` panel/badge/chip and `@media (forced-colors: active)` / `@media (prefers-reduced-motion: reduce)` CSS blocks (`PHOTO_STUDIO_PANEL_CSS`, `PHOTO_STUDIO_MEDIA_CSS`).
- `apps/web/src/photo-studio/boot/guides.ts` (`145` LOC): SVG composition overlays (`buildRuleOfThirdsSvg`, `buildGoldenSpiralSvg`, `buildHorizonCrosshairSvg`, `setSvgVisibility`) and PNG blob download helper (`triggerCanvasPngDownload`).
- `apps/web/src/photo-studio/boot/dom.ts` (`467` LOC): `PHOTO_STUDIO_CSS` (combining `.aw-ps-stage`/`.aw-ps-dock` `position: fixed`, `.aw-clean` / `html.aw-clean` / `body.aw-clean` `display: none` rules, and theme CSS alongside all `doc.body.appendChild` sites for `clean-view-coverage.test.ts`), refcounted `<style>` injector, `mountStudioDom`, and `copyViaHiddenTextarea`.
- `apps/web/src/photo-studio/boot/actions.ts` (`420` LOC): `createPhotoStudioActions` handling state emission (`emitState`), stage/letterbox crop layout (`syncStageLayout`), live context badge/card sync (`getContextBadges`, `getPostcardStamp`, `syncContextBarDom`, `syncDom`), guide/aspect/lighting/stamp actions, PNG postcard capture (`capturePostcard`), and shot card clipboard copy (`getShotCardText`, `copyShotCard`).
- `apps/web/src/photo-studio/boot/events.ts` (`112` LOC): `attachPhotoStudioListeners` subscribing to `PHOTO_STUDIO_CONTEXT_EVENTS`, `app.onRingChange`, window `resize`, capture-phase `keydown`, initial `syncDom()`, and full `stop()` teardown.
- `apps/web/src/photo-studio/boot.ts` (`143` LOC): keeps legacy initial preview constant (`1` existing `ip-hygiene` entry in `boot.ts`, `0` in `boot/*.ts`), exact named exports (`2` runtime values + `3` TypeScript interfaces), and `attachPhotoStudio` coordinator.
- `apps/web/src/photo-studio/boot/barrel.test.ts` (`52` LOC): locks exact runtime export keys (`PHOTO_STUDIO_CSS`, `attachPhotoStudio`), `<= 600` LOC ceiling across `boot.ts` and all `boot/*.ts` modules, and acyclic DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"apps/web/src/photo-studio/boot.ts": 1683` (`-1,683` cap LOC).

## Line counts (`wc -l`)

| File | LOC |
| --- | --- |
| `apps/web/src/photo-studio/boot.ts` | `143` |
| `apps/web/src/photo-studio/boot/dom.ts` | `467` |
| `apps/web/src/photo-studio/boot/actions.ts` | `420` |
| `apps/web/src/photo-studio/boot/css.ts` | `375` |
| `apps/web/src/photo-studio/boot/types.ts` | `200` |
| `apps/web/src/photo-studio/boot/guides.ts` | `145` |
| `apps/web/src/photo-studio/boot/events.ts` | `112` |
| `apps/web/src/photo-studio/boot/barrel.test.ts` | `52` |

## Checks

- `pnpm exec biome check --write apps/web/src/photo-studio/boot.ts apps/web/src/photo-studio/boot tools/check/src/ratchets/god-files-allowlist.json`: passed (`Checked 9 files` initially, `1` after `types.ts` fix).
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/web exec vitest run --project node src/photo-studio/ src/flags/clean-view-coverage.test.ts src/skeleton/bundle-diet.test.ts`: passed (`4` test files, `24` tests).
- Stage-1 (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on cdbac9822 in 42 s` (`24/24` repo checks in `4.3 s`, `@arcward/tool-check` + `@arcward/web` build/typecheck/lint/`490/490` test files / `2,955/2,955` tests in `37.2 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main @ e61d387a4` merged): full browser `env -u CI pnpm check` executed on the final PR head (`pnpm check passed on <short sha>` recorded on PR #6999).
