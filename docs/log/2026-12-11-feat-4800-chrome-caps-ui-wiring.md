# 2026-12-11 — Progressive Chrome Capabilities UI Wiring (`Refs #4800`, `Refs #4801`)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/feat-4800-chrome-caps-ui-wiring` (base: `origin/main` `a94fb52e7`)
- **Design reference:** `docs/design/38-chrome-capabilities.md` §5–§6

## What was built

Wired the already-landed lazy Chrome Capabilities modules (`pip-hud`, `clip-capture`, `audio/output-device`, `builtin-ai`) into the live Options Drawer, Photo Studio, Expedition Journal, and Field Guide UIs with **strict feature detection** (0 DOM when unsupported) and **0 B added to bare `/` cold boot**:

1. **`apps/web/src/chrome-caps/ui-triggers.ts` + `index.ts`** — Zero-static-runtime-import module exporting 5 zero-allocation synchronous feature probes (`hasDocumentPipFeature`, `hasAudioOutputSelectionFeature`, `hasFlightClipCaptureFeature`, `hasBuiltinSummarizerFeature`, `hasBuiltinTranslatorFeature`) and 4 progressive UI mount helpers:
   - `attachOptionsChromeCaps`: mounts **Pop out Mini-HUD** (`documentPictureInPicture`, pre-warming `../pip-hud/index.ts` lazily on drawer open so click -> `requestWindow()` stays synchronous) and **Audio Output** (`AudioContext.prototype.setSinkId`, enumerating `listAudioOutputDevices` on drawer open, applying `setAudioContextSinkId`, dispatching `arcward:audio-sink-change`, and watching `devicechange`).
   - `attachPhotoStudioClipCapture`: mounts **Record Flight Clip** (`VideoEncoder` + `VideoFrame`) inside Photo Studio's action bar, lazily loading `../clip-capture/index.ts` on click, driving `session.captureFrame()` via `subscribeSharedRaf`, and saving `.webm` clips cleanly (aborting cleanly on `dispose()`).
   - `attachJournalAiSummary`: mounts **Summarize Trip** (`Summarizer` / `ai.summarizer`) inside Expedition Journal's action bar + dismissible zero-`innerHTML` summary card, lazily loading `../builtin-ai/index.ts` on click with `AbortController` teardown.
   - `attachFieldGuideAiTranslate`: mounts target language `<select>` + **Translate** (`Translator` / `ai.translator`) inside Field Guide's header actions + dismissible zero-`innerHTML` translation card, lazily loading `../builtin-ai/index.ts` on click with `AbortController` teardown.
2. **Surgical panel hooks** (`apps/web/src/options-drawer/boot.ts`, `apps/web/src/photo-studio/boot.ts`, `apps/web/src/expedition-journal/boot.ts`, `apps/web/src/field-guide/boot.ts`): attached progressive controls, added WCAG 2.2 AA + `@media (forced-colors: active)` styles where needed, and disposed every handle inside each panel's `stop()`.
3. **Unit tests (`apps/web/src/chrome-caps/ui-triggers.test.ts`)**: covers all 5 probes (positive, negative, legacy `ai.*`, hostile getters), 0-DOM/0-import unsupported fallback, lazy pre-warm/click activation, error/empty recovery, teardown, and `import.meta.glob` cold-boot static-import guard.

## Verification & Measurements

- **Cold-boot impact (`#4765`):** `vite build` (`4.25 s`, `0` `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings) confirmed **`0 B` added to bare `/` HTML JS** (`hasChromeCapInHtml: false`), with 5 clean lazy split chunks (`builtin-ai-*.js`, `clip-capture-*.js`, `output-device-*.js`, `pip-hud-*.js`, `ui-triggers-*.js`).
- **Targeted tests:**
  - `src/chrome-caps/ui-triggers.test.ts --repeats 5`: **`6/6` × 5 PASS (`10 ms`)**.
  - `options-drawer.test.ts`, `photo-studio.test.ts`, `field-guide.test.ts`, `expedition-journal.test.ts`, `bundle-diet.test.ts`: **`5/5` files / `42/42` tests PASS (`2.05 s`)**.
- **Off-GPU workspace check:** `pnpm check --browser=none --no-shared-browser` — **`pnpm check passed on 5dbaf6c9d in 53 s`** (`0` cached: `19/19` repo checks in `9.5 s`; `@arcward/web` `lint` `1,109` files, `typecheck`, `build` `2,479` modules, `test:node` **`304/304` files / `1,758/1,758` tests**).
- **Real Chromium verification catches fixed before marking Ready (`8ee0e95ef`):**
  1. In Chromium 159 (where `Translator` is natively present), `.aw-fg-head-actions` lacked `flex-wrap: wrap` and overflowed Field Guide's `390×844` mobile dialog (`scrollWidth 395 > 373`). Fixed by adding `flex-wrap: wrap; max-width: 100%` to `.aw-fg-head-actions` and `max-width: 100%` + `36 px` mobile touch height to `.aw-fg-select`.
  2. Inserting `<select class="aw-fg-select">` as the first child of `.aw-fg-head-actions` caused `<dialog>.showModal()` to auto-focus the editable `<select>`, blocking immediate `Escape` dismissal. Fixed by anchoring `[langSelect, translateBtn]` after `Copy Field Note` and before `Close`, preserving first-focus on the Copy button.
- **Full uncached workspace + Chromium check (`pnpm check`, merged through `origin/main` `cc15b0e7c`):** **`pnpm check passed on 8ee0e95ef in 51 s`** (`0` cached across all `4` Node/lint/typecheck/build tasks `10.199 s` + `1` browser task `35.931 s`):
  - `19/19` repo checks (`3.1 s`)
  - `@arcward/web:lint` (`1,116` files, `638 ms`), `@arcward/web:typecheck`, `@arcward/web:build` (`2,483` modules, `3.62 s`)
  - `@arcward/web:test:node`: **`307 passed (307)` files / `1,777 passed (1,777)` tests (`8.99 s`)**
  - `@arcward/web:test:browser`: `chromium-isolated` **`104 passed (104)` files / `296 passed (296)` tests (`23.47 s`)** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests (`11.46 s`)** (`skeleton-shared.browser.test.ts` skipped).
