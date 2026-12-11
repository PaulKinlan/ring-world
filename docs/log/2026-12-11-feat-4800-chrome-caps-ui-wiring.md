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
- **Off-GPU workspace check:** `pnpm check --browser=none --no-shared-browser` — **`pnpm check passed on 5dbaf6c9d in 53 s`** (`0` cached: `19/19` repo checks in `9.5 s`; `@arcward/web` `lint` `1,109` files, `typecheck`, `build` `2,479` modules, `test:node` **`304/304` files / `1,758/1,758` tests**). Full `[chromium-slot]` `pnpm check` queued behind `PR #4994` (`#4982`).
