# 2026-12-08 — `ui-survey-callouts` PR 1/2 (`Refs #166`): projected callout panel, overlap solver, and isolated HTML-in-canvas adapter

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-post`)
- **Task:** `docs/tasks/ui-survey-callouts.md` (PR 1/2 of 2, `Refs #166`)
- **Branch:** `antigravity/feat-166-ui-survey-callouts`

## What changed

Implemented the isolated `@arcward/ui` projected world-space survey callout panel, pure float64 anchor resolver & overlap solver, and experimental HTML-in-canvas mount seam strictly behind `?flags=ui-survey-callouts` (OFF by default, zero `@arcward/core` changes, zero edits to `mount.ts`, `types.ts`, `style.ts`, `survey-readout/**`, or `waypoints/**`):

1. **`packages/ui/src/panels/survey-callouts/types.ts`** (re-exported additively from `packages/ui/src/index.ts`):
   - `SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts'`, `SURVEY_CALLOUTS_EVENT = 'arcward:ui-survey-callouts'`, `SURVEY_CALLOUTS_READY_EVENT = 'arcward:ui-survey-callouts-ready'`, `SURVEY_CALLOUTS_DATASET_KEY = 'awSurveyCalloutsEnabled'`, `MAX_SURVEY_CALLOUTS = 3`.
   - `CalloutRenderMode`, `SurveyCalloutPin`, and `SurveyCalloutsDetail` (including optional `readView` fallback reader and optional `canvas` host target for PR 2/2).
2. **`packages/ui/src/panels/survey-callouts/callout.ts`** (`resolveSurveyCalloutPos` & `buildSurveyCalloutPin` re-exported additively from `packages/ui/src/index.ts`):
   - `resolveSurveyCalloutPos`: returns `null` for `'sky'` hits and non-finite inputs; prefers exact `AtlasEntry.pos` matched via safe `featureRefKey(survey.feature.ref)`, then optional `getSurveyHitPos(survey)`, falling back cleanly to float64 `estimateSurveyHitPos(viewPose, survey.distanceM, radiusM, circumferenceM)` (preserving great-ring arch precision across `s = 0`).
   - `buildSurveyCalloutPin` & `calloutIconKind`: reuses `formatSurveyReadout` and `formatScaleHint` (zero duplicated formatting logic) and classifies target-kind icons (`ground` | `arch` | `water` | `landmark`).
   - `resolveCalloutOverlaps`: zero-allocation O(N²) (`N <= 3`) vertical separation solver with top/bottom viewport margin absorption.
   - `shouldUpdateTransform`: quantized `>= 0.25 px` / `>= 0.5°` change check avoiding redundant `style.transform` writes.
3. **`packages/ui/src/panels/survey-callouts/html-in-canvas.ts`**:
   - Confines experimental Chrome origin-trial HTML-in-canvas (`layoutsubtree` / `requestPaint`) behind `HtmlInCanvasHost`, `detectHtmlInCanvasSupport`, and `createCalloutMountAdapter` per `docs/decisions/2026-12-07-ui-html-in-canvas.md`.
   - Selects `'html-in-canvas'` only when supported AND neither `prefers-reduced-motion` nor `forced-colors` forces static overlay presentation; keeps identical DOM elements in the accessibility tree in both modes; triggers `requestPaint()` only on dirty frames and falls back cleanly to `'overlay'` if `requestPaint()` throws.
4. **`packages/ui/src/panels/survey-callouts/panel.ts`**:
   - Auto-discovered (`id: 'survey-callouts'`, `area: 'top-left'`, `order: 99`), completely dormant (`hidden`, `0` DOM children, `0` rAF loops) unless activated by `SURVEY_CALLOUTS_EVENT` or `SURVEY_CALLOUTS_DATASET_KEY`.
   - Dispatches `SURVEY_CALLOUTS_READY_EVENT` on mount after registering its event listener (preventing async startup races).
   - Pre-allocates `3` DOM slots + `ProjectedMarker` / `CalloutRect` / `ViewState` scratch buffers on first activation (zero per-frame heap allocations).
   - Inherits Part 1's `--aw-bg` / `--aw-bg-alpha` (`0.76..0.88`, WCAG 2.2 AA `>= 4.5:1` over `#ffffff` and `#000000`), scales cleanly across `--aw-scale` `0.75..2.0`, suppresses off-screen edge-chasing pins under `prefers-reduced-motion: reduce`, honors `prefers-reduced-transparency`, `prefers-contrast: more`, `forced-colors: active`, and `.aw-clean` (stopping rAF immediately via `MutationObserver` + guard checks), uses `role="group"` + `aria-label` with zero duplicate `aria-live`, and emits low-frequency `obs.event('ui.survey_callouts.mode', ...)` telemetry (zero coordinates).
5. **Tests & discovery:**
   - `packages/ui/src/panels/survey-callouts/survey-callouts.test.ts` (12 Node unit tests).
   - `packages/ui/src/panels/survey-callouts/survey-callouts.browser.test.ts` (7 Chromium browser tests).
   - `packages/ui/src/mount.browser.test.ts`: additive `'survey-callouts'` panel discovery entry.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl).
- `pnpm exec biome check packages/ui/src/index.ts packages/ui/src/mount.browser.test.ts packages/ui/src/panels/survey-callouts`: **PASS** (`0` errors, `0` warnings).
- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS**.
- `pnpm --filter @arcward/web build`: **PASS** (`444` modules, `554 ms`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: **20/20 files, 95/95 tests PASS** (`330 ms`; `survey-callouts.test.ts`: `12/12` PASS).
- Headless Chromium (`chromium-isolated`):
  - `src/panels/survey-callouts/survey-callouts.browser.test.ts`: **7/7 PASS** (`976 ms`).
    - **3-pin per-frame projection & DOM update median:** **`10.0 us` (`0.0100 ms`)** — **20× under the `0.200 ms` budget** (`CLS = 0`, `translate3d` transforms only).
    - **WCAG 2.2 AA contrast:** `>= 4.5:1` verified on all text elements over `#ffffff` and `#000000` at both `sceneLuminance: 0` (`0.76`) and `sceneLuminance: 1` (`0.88`).
  - `src/mount.browser.test.ts`: **20/20 PASS** (`ui panel survey-callouts: 0.0001 ms/frame` dormant).
  - `src/a11y.browser.test.ts`: **6/6 PASS**.

## Follow-up

- **PR 2/2 (`apps/web`, `Closes #166`):** Wire `apps/web/src/survey-callouts/boot.ts` and lazy `?flags=ui-survey-callouts` + `KeyI` hotkey in `apps/web/src/flags/ui-survey-callouts.ts` consuming the public `@arcward/ui` exports added here.
