# 2026-12-10 — Photo Mode v3: 26/26 Live Generator Framing Guides, Defaulted Option B 3L+3W Skylight Awareness, Clean View, Forced-Colors & Mobile Clamp

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-photo-mode-v3-26gen-mobile`
- **Scope (`apps/web/src/photo-mode/**` + fresh log):**
  - `apps/web/src/photo-mode/flavor.ts` (new): Pure-leaf curated photography & golden-hour guide covering all **26/26** live registered world generators (`Object.hasOwn`-safe `hasCuratedPhotoModeGenerator`, deterministic `27+` fallback `PHOTO_MODE_FALLBACK_PROFILE`, `resolvePhotoModeGeneratorId`, `resolvePhotoModeOptionBBandPairs` normalizing omitted `bands` on `ends === 'caps'` + `oneill-banded-v1` to `3` pairs `3L+3W` while keeping Option A `bands === 1` and open rings at `0`, multi-tile wrap-safe `isPhotoModePosInOptionBWindow`, and `resolvePhotoModeSceneGuide`).
  - `apps/web/src/photo-mode/state.ts`: Added `body.aw-clean` Clean View guard and IME `keyCode === 229` guard alongside `isComposing` in both `shouldIgnorePhotoModeHotkey` and `shouldIgnorePhotoModeEscape`; added optional additive scene guide fields to `PhotoModeState`.
  - `apps/web/src/photo-mode/ui.ts`: Ref-counted stylesheet (`PHOTO_MODE_STYLE_ID`, `PHOTO_MODE_HUD_CSS`), 4-selector Clean View hiding (respecting Photo Mode's own `html.aw-photo-hide-hud`), desktop audio-caption yield (`bottom: 120px`) + viewport clamping (`max-width: calc(100vw - 24px)`, `max-height: calc(100dvh - 108px)`), post-base `@media (max-width: 600px)` mobile clamp (`>= 32px` tap targets), complete `@media (forced-colors: active)` (`forced-color-adjust: auto`, matching `.aw-ui button.aw-photo-btn` specificity, `:hover:not(:disabled)`, `:disabled`, `CanvasText` labels), and compact biome framing strip + one-click `Best Light` button.
  - `apps/web/src/photo-mode/boot.ts`: Wired live `resolvePhotoModeSceneGuide` across mount, `setActive(true)`, view pose updates, and `onRingChange`, plus `applyBestLight()` snapping to curated solar phase and framing guide.
  - `apps/web/src/photo-mode/photo-mode.test.ts` & `apps/web/src/photo-mode/photo-mode.browser.test.ts` (new): Full Node + real Chromium verification.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/photo-mode/`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/photo-mode/photo-mode.test.ts` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/photo-mode/photo-mode.browser.test.ts`): PASS (`1440×900` 0 px overlap vs wide 340px Share, Help, Options, Compass, Captions; `390×844` mobile on-screen clamp; Clean View vs `hideHud`; live `Best Light` on defaulted Option B `oneill-banded-v1`; clean ref-counted style teardown)
- `./node_modules/.bin/vite build apps/web`: PASS
