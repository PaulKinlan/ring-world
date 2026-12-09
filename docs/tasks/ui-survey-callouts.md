---
id: ui-survey-callouts
title: "Diegetic HTML-in-canvas and projected world-space survey callouts (#166 Part 2)"
milestone: M2
wave: 14
package: packages/ui
owns:
  - packages/ui/src/panels/survey-callouts/**
  - packages/ui/src/index.ts                       # additive re-exports only (SURVEY_CALLOUTS_* events & types)
  - packages/ui/src/mount.browser.test.ts          # additive 'survey-callouts' discovery entry only
  - apps/web/src/survey-callouts/**                # survey pin bridge, KeyI toggle, async-safe mount handshake
  - apps/web/src/flags/ui-survey-callouts.ts
  - apps/web/src/flags/ui-survey-callouts.test.ts
  - apps/web/src/flags/ui-survey-callouts.browser.test.ts
depends_on:
  - ui-adaptive-scrim
  - ui-atlas-and-waypoints
  - ui-theodolite-and-controls
  - survey-pointer
critical_path: false
size: M
design:
  - 00-vision.md
  - 05-architecture.md
  - 07-world-addresses.md
  - 08-performance-and-observability.md
  - 14-threads-and-workers.md
  - 20-core-loop.md
  - 30-accessibility.md
---

## Goal

Complete the second half of `#166` (following Part 1 `docs/tasks/ui-adaptive-scrim.md` / `#789`) by adding **diegetic, projected world-space survey callouts and an isolated HTML-in-canvas mount seam** behind `?flags=ui-survey-callouts`. Today, surveying a ridge, distant rim wall, or point 200 million km overhead on the arch updates only the corner `survey-readout` panel; this task anchors crisp, subtle distance/sector/landmark pins directly onto the surveyed 3D ring position (retaining up to 3 recent pins in view, edge-clamped with directional arrows when looking away) so the ring's million-kilometre scale reads immediately in-world.

Per accepted decision `docs/decisions/2026-12-07-ui-html-in-canvas.md` and `docs/design/05-architecture.md`, the experimental HTML-in-canvas API is strictly isolated behind a defensive adapter seam inside `packages/ui/src/panels/survey-callouts/html-in-canvas.ts`: browsers exposing the origin-trial API paint the HTML callout subtree directly into the canvas while keeping every element in the DOM accessibility tree (`docs/design/30-accessibility.md`), and every other browser runs the identical HTML/CSS overlay fallback seamlessly. All projection uses existing float64 cylindrical math (`packages/ui/src/panels/waypoints/project.ts`) with **zero `@arcward/core` changes, zero edits to `packages/ui/src/mount.ts`, `types.ts`, `style.ts`, `survey-readout/**`, or `waypoints/**`, zero new `package.json` dependencies, and zero manual Cloudflare secrets**.

## Consumes

Every consumed package and symbol is verified against the workspace `package.json` manifests:

- `@arcward/core` (read-only, no contract edits; declared in `packages/ui/package.json` and `apps/web/package.json`):
  - `RingPos`, `RingSpec`, `SurveyResult`, `AtlasEntry`, `ViewState`, `emptyViewState`, `featureRefKey`, `deltaPosS`.
- `@arcward/address` (read-only; declared in `packages/ui/package.json` and `apps/web/package.json`):
  - `featureName` (used via `formatSurveyReadout`).
- `@arcward/obs` (read-only; declared in `packages/ui/package.json` and `apps/web/package.json`):
  - `obs.event`, `obs.count` for low-frequency `ui.survey_callouts.toggle`, `ui.survey_callouts.mode` (`'overlay' | 'html-in-canvas'`), and `ui.survey_callouts.pin` (aggregate counts/modes only; never log exact coordinates per `32-telemetry-privacy.md`).
- `packages/ui` internals (read/call only; do not modify; **zero `@arcward/sim`, `@arcward/render`, or `@arcward/worldgen` imports inside `packages/ui`**):
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`, `packages/ui/src/types.ts`).
  - `h`, `setAttr`, `setText` (`packages/ui/src/dom.ts`), `formatLength` (`packages/ui/src/format.ts`).
  - `projectRingPosInto`, `estimateSurveyHitPos`, `ringCircumferenceM`, `ProjectedMarker`, `ViewPose`, `DEFAULT_MARKER_MARGIN_PX` (`packages/ui/src/panels/waypoints/project.ts`) — exact float64 cylindrical projection using `deltaPosS` and `2 * sin(theta / 2)^2` matching `packages/render/src/frame/camera.ts` from `10 m` terrain to `300M km` overhead arch.
  - `formatSurveyReadout` (`packages/ui/src/panels/survey-readout/format.ts`) and `formatScaleHint`, `MAX_SURVEY_PINS` (`packages/ui/src/panels/survey-readout/theodolite.ts`).
  - Adaptive scrim tokens (`SCRIM_ALPHA_MIN`, `SCRIM_ALPHA_DEFAULT`, `SCRIM_ALPHA_MAX`, `scrimAlphaForLuminance`, `--aw-bg`, `--aw-bg-alpha`, `packages/ui/src/scrim.ts`) — inheriting Part 1's luminance-adapted contrast floor automatically.
- `apps/web`:
  - `App` (`app.spec`, `app.sim`, `app.readLiveView()`, `app.readCurrentView?.()`, `app.onRingChange`), `FeatureFlag` (`apps/web/src/skeleton/flags.ts`).

## Produces

Recommended 2-PR split so the isolated UI callout engine + HTML-in-canvas adapter and the lazy web flag wiring land cleanly and independently:

### PR 1/2 — Projected callout panel, overlap solver, and isolated HTML-in-canvas adapter (`packages/ui`)

Additive exports from `packages/ui/src/index.ts` backed by `packages/ui/src/panels/survey-callouts/**`:

- **Public event constants & types (`packages/ui/src/panels/survey-callouts/types.ts`, re-exported from `packages/ui/src/index.ts`):**
  - `SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts'`.
  - `SURVEY_CALLOUTS_EVENT = 'arcward:ui-survey-callouts'` (web -> dormant panel snapshot/toggle event).
  - `SURVEY_CALLOUTS_READY_EVENT = 'arcward:ui-survey-callouts-ready'` (panel -> web mount-ready handshake preventing async `mountUi` startup races).
  - `SURVEY_CALLOUTS_DATASET_KEY = 'awSurveyCalloutsEnabled'` (`document.documentElement.dataset` seed before lazy mount completes).
  - `MAX_SURVEY_CALLOUTS = 3` (matching `MAX_SURVEY_PINS` in `survey-readout/theodolite.ts`).
  - `CalloutRenderMode = 'overlay' | 'html-in-canvas'`.
  - `SurveyCalloutPin`: `{ id: string; title: string; kindLabel: string; material: string | null; scaleHint: string | null; pos: RingPos; isPrimary: boolean; isNew: boolean; isArch: boolean }`.
  - `SurveyCalloutsDetail`: `{ enabled: boolean; visible: boolean; pins?: readonly SurveyCalloutPin[] }`.
- **Pure callout model, anchor resolver & overlap solver (`packages/ui/src/panels/survey-callouts/callout.ts`):**
  - `resolveSurveyCalloutPos(survey, atlasEntries, viewPose, radiusM, circumferenceM, getSurveyHitPos?) -> RingPos | null`:
    - Returns `null` for `survey.kind === 'sky'` or non-finite inputs.
    - Prefers exact `AtlasEntry.pos` (via `featureRefKey(survey.feature.ref)`), then `getSurveyHitPos(survey)`, falling back cleanly to float64 `estimateSurveyHitPos(viewPose, survey.distanceM, radiusM, circumferenceM)`.
  - `buildSurveyCalloutPin(survey, pos, isPrimary, id) -> SurveyCalloutPin`: derives concise title, kind label, optional material, `isNew`, `isArch` (`survey.kind === 'arch'`), and `formatScaleHint(survey.distanceM)` using existing `formatSurveyReadout` + `formatScaleHint` helpers (zero duplicated formatting logic).
  - `resolveCalloutOverlaps(rects, viewportHeight, marginPx, count)`: zero-allocation O(N²) (`N <= 3`) vertical separation pass nudging overlapping on-screen callout pills apart cleanly within `[marginPx, viewportHeight - marginPx]` so concurrent pins never obscure each other.
  - `shouldUpdateTransform(prevX, prevY, prevDeg, nextX, nextY, nextDeg)`: quantized change check (`>= 0.25 px` or `>= 0.5°`) eliminating redundant `style.transform` writes when the camera is still.
- **Isolated HTML-in-canvas mount adapter (`packages/ui/src/panels/survey-callouts/html-in-canvas.ts`):**
  - `HtmlInCanvasHost` minimal duck-typed interface (`canvas: HTMLCanvasElement`, `requestPaint?(): void`) so experimental Chrome origin-trial APIs never leak unstable types outside this file (`docs/decisions/2026-12-07-ui-html-in-canvas.md`, `05-architecture.md`).
  - `detectHtmlInCanvasSupport(canvas: HTMLCanvasElement | null): boolean`: pure defensive feature check (verifies `canvas` supports the experimental `layoutsubtree` / `requestPaint` HTML-in-canvas surface without throwing in Node, JSDOM, Firefox, Safari, or standard Chromium).
  - `createCalloutMountAdapter(overlayHost, canvas, prefersReducedMotion, forcedColors)`:
    - Selects `'html-in-canvas'` only when `detectHtmlInCanvasSupport(canvas)` is true **and** neither `prefersReducedMotion` nor `forcedColors` forces static overlay presentation; otherwise selects `'overlay'`.
    - Exposes `{ mode, root, notifyDirty(), destroy() }`: keeps the identical HTML elements inside the DOM accessibility tree in both modes (`30-accessibility.md`), triggers `requestPaint()` only when callout geometry/text changes, and falls back to `'overlay'` cleanly if the experimental API throws at runtime.
- **Dormant auto-discovered callout panel (`packages/ui/src/panels/survey-callouts/panel.ts`):**
  - Auto-discovered via `discoverPanels()` (`id: 'survey-callouts'`, `area: 'top-left'`, `order: 99`, rendered in a full-viewport `position: fixed; inset: 0; pointer-events: none; z-index: 2` layer matching `packages/ui/src/panels/waypoints/panel.ts`).
  - Completely dormant (`hidden`, `0` rAF callbacks, `0.000 ms`) unless `?flags=ui-survey-callouts` activates it via `SURVEY_CALLOUTS_EVENT` or `SURVEY_CALLOUTS_DATASET_KEY`.
  - Dispatches `SURVEY_CALLOUTS_READY_EVENT` on mount so late-mounting UI never misses an activation or initial pin snapshot from `boot.ts`.
  - Pre-allocates `MAX_SURVEY_CALLOUTS = 3` DOM callout slots + `ProjectedMarker` + `ViewState` scratch buffers on first activation (zero per-frame heap allocations).
  - **Diegetic styling & WCAG 2.2 AA compliance (`30-accessibility.md`):**
    - Subtle leader-tick anchor + pill badge using `var(--aw-bg)` (inheriting Part 1's adaptive `--aw-bg-alpha` `0.76..0.88` contrast floor `>= 4.5:1` over `#ffffff` and `#000000`), crisp target-kind SVG glyph + text label (Ground / Arch / Water / Landmark — never relying on color alone), live projected chord distance (`formatLength`), and concise scale hint on the primary active pin.
    - Edge-clamps off-screen / behind-camera pins with a directional chevron (`arrowDeg`) unless `prefers-reduced-motion: reduce` is active — under `prefers-reduced-motion: reduce`, suppresses animated leader/slide transitions and hides off-screen edge-chasing pins cleanly (the corner `survey-readout` panel remains the static fallback per `#166`).
    - Auto-hides completely in `.aw-clean`, respects `--aw-scale` (`0.75..2.0`), `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)`, and `@media (forced-colors: active)`.
    - Keeps callout nodes `role="group"` with concise `aria-label` (avoiding duplicate `aria-live` chatter since `survey-readout` already announces every survey hit!).
    - Stops its `requestAnimationFrame` loop immediately whenever hidden, empty (`0` pins), in `.aw-clean`, or destroyed.

### PR 2/2 — Lazy `?flags=ui-survey-callouts` web bridge & `KeyI` toggle (`apps/web`)

- **`apps/web/src/survey-callouts/boot.ts` (+ `boot.test.ts`):**
  - Bridges `app.sim.on('survey', ...)`, `app.onRingChange(...)`, and `app.readLiveView()` to the dormant `survey-callouts` panel via `SURVEY_CALLOUTS_EVENT`, listening for `SURVEY_CALLOUTS_READY_EVENT` to replay active state immediately upon mount (zero async startup race).
  - Maintains up to `MAX_SURVEY_CALLOUTS = 3` deduplicated recent non-sky survey pins per ring, clearing them cleanly on `app.onRingChange` and on teardown.
  - Emits low-frequency `obs.event` telemetry (`ui.survey_callouts.toggle`, `ui.survey_callouts.pin`, `ui.survey_callouts.mode`) with zero coordinate logging.
- **`apps/web/src/flags/ui-survey-callouts.ts` (+ `.test.ts` + `.browser.test.ts`):**
  - Activated strictly behind `?flags=ui-survey-callouts`; dynamically imports `apps/web/src/survey-callouts/boot.ts` so default pages add `0` bundle bytes and `0 ms` CPU.
  - Wires collision-free **`KeyI`** hotkey (verified unused across `packages/input`, `packages/ui`, and `apps/web`) to toggle world-space callout pins on/off while leaving the corner `survey-readout` untouched, strictly guarded against `dialog[open]`, editable targets (`INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable`), modifiers (`ctrlKey`/`metaKey`/`altKey`/`shiftKey`), `repeat`, and `.aw-clean`.

## Steps

1. **PR 1/2 — Unit & browser tests first (`packages/ui/src/panels/survey-callouts/*.test.ts`):**
   - `survey-callouts.test.ts` (Node):
     - `resolveSurveyCalloutPos`: prefers `AtlasEntry.pos`, falls back to `getSurveyHitPos` and `estimateSurveyHitPos`, returns `null` for `'sky'` and non-finite inputs, and preserves float64 precision at great-ring arch distances (`R = 1.53e11 m`, `s = 0` seam wrap).
     - `resolveCalloutOverlaps`: separates 2–3 overlapping callout boxes cleanly within viewport bounds without allocating.
     - `detectHtmlInCanvasSupport` & `createCalloutMountAdapter`: returns `'overlay'` cleanly in standard environments, switches to `'html-in-canvas'` on a mock origin-trial host when motion/contrast prefs permit, invokes `requestPaint()` only on dirty frames, and falls back safely to `'overlay'` if `requestPaint()` throws.
   - `survey-callouts.browser.test.ts` (Chromium):
     - Dormant (`hidden`, `0` rAF work) when flag is off.
     - Projects ground and overhead-arch survey pins accurately onto viewport coordinates via `projectRingPosInto`, edge-clamps behind-camera pins with directional chevron, and stops rAF immediately when cleared or hidden.
     - Dispatches `SURVEY_CALLOUTS_READY_EVENT` on mount and honors `SURVEY_CALLOUTS_DATASET_KEY`.
     - Accessibility & contrast check: WCAG 2.2 AA (`>= 4.5:1`) over `#ffffff` and `#000000` at both `sceneLuminance: 0` (`0.76`) and `sceneLuminance: 1` (`0.88`), scales across `--aw-scale` `0.75..2.0`, respects `prefers-reduced-motion: reduce` (no animated transitions, no off-screen edge-chasing), honors `.aw-clean` auto-hide, and keeps zero duplicate `aria-live` announcements.
     - Per-frame update budget check: measure 3 active projected callouts updating over 200 frames (`< 0.20 ms` median real budget; Vitest CI guard fails only at `10× = 2.0 ms` per `AGENTS.md` Rule 9, printing measured microseconds).
2. **PR 1/2 — Implement `packages/ui/src/panels/survey-callouts/**` and additive `packages/ui/src/index.ts`:**
   - Implement `types.ts`, `callout.ts`, `html-in-canvas.ts`, `panel.ts`, and additive re-exports in `packages/ui/src/index.ts`.
   - Run `node tools/check/src/cli.ts`, `pnpm --filter @arcward/ui typecheck`, `lint`, and Node + Chromium tests.
3. **PR 2/2 — Implement web bridge and lazy flag (`apps/web`):**
   - Write `apps/web/src/survey-callouts/boot.test.ts`, `apps/web/src/flags/ui-survey-callouts.test.ts`, and `apps/web/src/flags/ui-survey-callouts.browser.test.ts` covering:
     - `0` DOM / `0` work when flag is absent.
     - Async startup order independence (`boot.ts` before `mountUi` AND `mountUi` before `boot.ts`).
     - Survey pin lifecycle (`sim` `'survey'` -> projected pin, capped at `3`, cleared on `onRingChange`, clean teardown).
     - `KeyI` hotkey guards (`dialog[open]`, editable inputs, modifiers, `repeat`, `.aw-clean`).
   - Implement `apps/web/src/survey-callouts/boot.ts` and `apps/web/src/flags/ui-survey-callouts.ts`.
   - Run `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web check`, `vite build`, and verify visually on Cloudflare Preview behind `?flags=ui-onboarding-and-privacy,ui-adaptive-scrim,ui-survey-callouts`.

## Definition of done

- Both PR 1/2 (`packages/ui/src/panels/survey-callouts/**`, additive `packages/ui/src/index.ts`) and PR 2/2 (`apps/web/src/survey-callouts/**`, `apps/web/src/flags/ui-survey-callouts*`) pass `node tools/check/src/cli.ts`, `pnpm check`, and all Node + Chromium Vitest tests with zero console errors.
- **Performance budgets (recorded in session log):**
  - Per-frame callout projection & DOM update (`3` active pins): **`< 0.20 ms`** median per frame (zero per-frame heap allocations; Vitest CI guard `10× = 2.0 ms` per `AGENTS.md` Rule 9).
  - Idle / hidden / flag-off cost: `0.000 ms` (`0` rAF loops running; lazy dynamic import adds `0` default bundle bytes).
  - Layout stability: `CLS = 0` (`position: fixed; inset: 0; pointer-events: none` + `translate3d(...)` transforms only).
- **Accessibility (`docs/design/30-accessibility.md`):**
  - Meets WCAG 2.2 AA (`>= 4.5:1`) over `#ffffff` and `#000000` across `sceneLuminance: 0..1` (`--aw-bg-alpha` `0.76..0.88`) and `--aw-scale: 0.75..2.0`.
  - Conveys target kind and direction via icon + text label + chevron (never color alone); honors `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more`, `forced-colors: active`, and `.aw-clean`; preserves DOM accessibility tree in both `'overlay'` and `'html-in-canvas'` modes.
- **HTML-in-canvas isolation (`docs/decisions/2026-12-07-ui-html-in-canvas.md`):** Experimental API calls exist strictly inside `packages/ui/src/panels/survey-callouts/html-in-canvas.ts`, never throw when absent, and fall back cleanly to the DOM overlay path everywhere.
- **Strict isolation:** Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`, `packages/ui/src/style.ts`, `packages/ui/src/panels/survey-readout/**`, or `packages/ui/src/panels/waypoints/**` (only an additive `'survey-callouts'` panel-discovery entry in `packages/ui/src/mount.browser.test.ts`); zero manual Cloudflare secrets; verified on preview URL behind `?flags=ui-onboarding-and-privacy,ui-adaptive-scrim,ui-survey-callouts` (closes `#166` when PR 2/2 merges!).

## Out of scope

- **Adaptive luminance scrim (`--aw-bg-alpha`):** Already shipped in Part 1 (`docs/tasks/ui-adaptive-scrim.md`, `#789`); this task inherits its tokens cleanly without editing `scrim.ts` or `style.ts`.
- **WebGPU depth-occluded 3D shader compositing of HTML-in-canvas textures inside `packages/render`:** Deferred to a dedicated render follow-up once browser HTML-in-canvas `copyExternalImageToTexture` / WebGPU interop stabilizes past origin trial; v1 delivers the isolated UI adapter seam and full DOM overlay path.
- **Changing `SurveyResult` or `SimToMain` wire messages in `@arcward/core`:** Explicitly avoided in v1 by resolving exact float64 hit positions from existing `AtlasEntry.pos` and `estimateSurveyHitPos`.
- **Editing `packages/ui/src/panels/survey-readout/**` or `waypoints/**`:** Kept 100% untouched so the corner readout remains the rock-solid fallback and existing waypoint markers stay disjoint.
