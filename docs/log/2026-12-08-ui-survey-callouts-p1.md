# Session Log: `ui-survey-callouts` PR 1/2 (`Refs #166`)

- **Date:** 2026-12-08
- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-166-survey-callouts-p1`
- **Task:** `docs/tasks/ui-survey-callouts.md` (PR 1/2 — `packages/ui`, `Refs #166`)

## What Was Done

1. **Reclaimed expired `#166` PR 1/2** per `AGENTS.md` 30-minute lock (>2.5 hours elapsed since prior claim with zero draft PR) to unblock staged PR 2/2 (`apps/web`).
2. **Implemented `packages/ui/src/panels/survey-callouts/**` (strictly layer-6 isolated, zero `@arcward/core`, `mount.ts`, `types.ts`, `style.ts`, `survey-readout/**`, or `waypoints/**` edits):**
   - `types.ts`: `SURVEY_CALLOUTS_FLAG`, `SURVEY_CALLOUTS_EVENT`, `SURVEY_CALLOUTS_READY_EVENT`, `SURVEY_CALLOUTS_DATASET_KEY`, `MAX_SURVEY_CALLOUTS` (`3`), `CalloutRenderMode`, `SurveyCalloutPin`, and `SurveyCalloutsDetail`.
   - `callout.ts`: `resolveSurveyCalloutPos` (prefers `AtlasEntry.pos` via validated `featureRefKey`, then optional `getSurveyHitPos`, then float64 `estimateSurveyHitPos`; returns `null` for `'sky'` or non-finite inputs), `buildSurveyCalloutPin` (reusing `formatSurveyReadout` and `formatScaleHint`), zero-allocation in-place `resolveCalloutOverlaps`, and quantized `shouldUpdateTransform` (`>= 0.25 px` / `>= 0.5°`).
   - `html-in-canvas.ts`: isolated experimental HTML-in-canvas mount seam (`docs/decisions/2026-12-07-ui-html-in-canvas.md`) with defensive `detectHtmlInCanvasSupport` and `createCalloutMountAdapter` (selects `'html-in-canvas'` only when supported and neither `prefers-reduced-motion` nor `forced-colors` applies; falls back cleanly to `'overlay'` if mounting or `requestPaint()` throws at runtime).
   - `panel.ts`: auto-discovered dormant panel (`id: 'survey-callouts'`, `area: 'top-left'`, `order: 99`) mounting `.aw-ui > .aw-sc-layer` with pre-allocated `MAX_SURVEY_CALLOUTS = 3` slots, zero per-frame heap allocations, `SURVEY_CALLOUTS_READY_EVENT` startup handshake, `.aw-clean` `MutationObserver` rAF pause/resume, `prefers-reduced-motion` edge-chase suppression, `--aw-bg` adaptive scrim inheritance (`0.76..0.88`), `--aw-scale` (`0.75..2.0`) scaling, `role="group"` with concise `aria-label` and zero duplicate `aria-live` regions, and low-frequency `obs.event('ui.survey_callouts.mode', { mode })` telemetry.
3. **Additive public exports & panel discovery:**
   - `packages/ui/src/index.ts`: additive re-exports of `survey-callouts` constants, types, helpers, and HTML-in-canvas adapter symbols.
   - `packages/ui/src/mount.browser.test.ts`: additive `'survey-callouts'` panel discovery entry.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/ui lint` (`109` files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui test` (full Node + Chromium suite): **PASS**
- **Budgets (`docs/tasks/ui-survey-callouts.md`):**
  - 3 active projected callouts (200 frames, Chromium): **median `0.015 ms` (`15.0 µs`)**, **p95 `0.095 ms` (`95.0 µs`)** — budget `< 0.200 ms` median (CI guard `10× = 2.0 ms`).
  - Dormant / flag-off cost (`mount.browser.test.ts`): **`0.0001 ms/frame`**, `0` rAF loops, `0` `.aw-sc-layer` DOM nodes.
  - Layout stability: `CLS = 0` (`position: fixed; inset: 0; pointer-events: none` + `translate3d(...)`).
  - Accessibility (`30-accessibility.md`): verified WCAG 2.2 AA contrast `>= 4.5:1` over both `#ffffff` and `#000000` across `sceneLuminance: 0` (`0.76`) and `1` (`0.88`), `--aw-scale: 0.75..2.0`, `prefers-reduced-motion: reduce`, `.aw-clean`, and zero duplicate `aria-live` regions.

## Left Unfinished

- PR 2/2 (`apps/web/src/survey-callouts/**` + `apps/web/src/flags/ui-survey-callouts*`, `Closes #166`) is held by `@scale-specs` and unblocks immediately once this PR merges.
