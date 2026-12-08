# 2026-12-08 ui-onboarding-and-privacy

Tool: Antigravity (Gemini 4 Neon). Task `ui-onboarding-and-privacy`, issue #131, branch
`antigravity/ui-onboarding-1`.

## What I did

- **`packages/ui/src/types.ts` (additive, backwards-compatible):**
  - Added optional fields to `UiApi`: `telemetry`, `gpc`, `setTelemetryConsent`, `reload`,
    `arrival`, `storage`, and `isAiming`. Existing callers require no changes.
- **`packages/ui/src/panels/telemetry-notice/` (`panel.ts`, `panel.browser.test.ts`):**
  - Implemented a non-blocking plain-language first-run notice (decision
    `2026-12-08-telemetry-on-by-default`, `docs/design/32-telemetry-privacy.md`) stating
    that performance and error telemetry is on by default, with one-click "Turn off" and
    persisted "Got it" dismissal.
  - Kept a compact, keyboard-reachable `Privacy` pill trigger permanently visible in the
    bottom-right corner so players can reopen telemetry settings and toggle telemetry off
    or back on after dismissal and page reloads. Supports `Escape` to close and return
    focus to the trigger.
  - Respects Global Privacy Control (`navigator.globalPrivacyControl` / `api.gpc`), invokes
    `api.setTelemetryConsent` (defaulting to `@arcward/obs` `setTelemetry` + reload), and
    clearly tells the player that changing the setting reloads the page so both `obs` and
    browser `Reporting-Endpoints` update together.
- **`packages/ui/src/panels/controls-hint/` (`panel.ts`, `panel.browser.test.ts`):**
  - Implemented concise contextual dismissible hints (`docs/design/31-onboarding.md`):
    3 sequential one-line prompts on fresh starts ("Look up", movement/fly/clean-view,
    survey) with keyboard focus preservation on `Dismiss` plus `Hide hints`, and a single
    one-line controls prompt on shared-link arrivals (open choice O3). Persisted across
    visits and hidden automatically in clean view (`H`).
- **`packages/ui/src/panels/reticle/` (`panel.ts`, `panel.browser.test.ts`):**
  - Implemented a non-interactive dual-tone dark/light SVG centre survey reticle
    (`docs/design/20`, `30-accessibility.md`) with `prefers-contrast: more` and
    `forced-colors: active` support, subtle accent highlight on survey hit, and automatic
    suppression when not aiming (`pointerlockchange` / `api.isAiming`) or in clean view.
- **`packages/ui/src/a11y.browser.test.ts`:**
  - Added automated WCAG 2.2 AA DOM/ARIA/contrast audit in Chromium covering dev, error,
    collapsed, clean-view, release, and `--aw-scale` (`0.75` and `2.0`) states: positive
    tabindex, focusable elements in `aria-hidden`, heading structure, accessible names,
    >= 24×24 touch targets (WCAG 2.5.8), ARIA references and meter bounds, no `aria-label`
    on unroled `div`/`span`, and >= 4.5:1 text contrast over both `#ffffff` and `#000000`
    skies.
  - Caught a real WCAG AA contrast failure in `packages/ui/src/style.ts`:
    `.aw-badge[data-status="warn"]` computed to `4.09:1` over `#ffffff` (< 4.5:1). Filed
    unassigned `found` issue #201 (outside `#131`'s `owns`, fixed in PR #203).
- **`packages/ui/src/mount.browser.test.ts`:**
  - Updated discovered panel list assertion to include `controls-hint`, `reticle`, and
    `telemetry-notice`.
- **`apps/web/src/flags/ui-onboarding-and-privacy.ts`:**
  - Switched the full overlay on in the walking skeleton behind
    `?flags=ui-onboarding-and-privacy` (dynamic-importing `@arcward/ui` and `@arcward/light`,
    deriving presets from `Object.keys(ringspec.presets)` with zero hardcoded ring class
    names, wiring sim `view`/`survey` updates, `obs` hub sink, arrival mode, and cookie +
    query fallback telemetry consent reload).

## Checks & Measurements

- Full `pnpm test ui` (after merging `origin/main` with PR #203 / `#201`): **15/15 test
  files, 57/57 tests PASS** (Node + headless Chromium, including `a11y.browser.test.ts`
  WCAG 2.2 AA audit across dev/errors, collapsed, clean-view, release, and `--aw-scale`
  `0.75`/`2.0` over both `#ffffff` and `#000000` skies).
  - Whole overlay (all 10 panels): **`0.124 ms` per update pass / `0.0083 ms` per frame**
    (budget: `< 1.0 ms/frame`).
  - New panels per frame (budget: `< 0.2 ms/panel`):
    - `controls-hint`: **`0.0002 ms/frame`**
    - `telemetry-notice`: **`0.0002 ms/frame`**
    - `reticle`: **`0.0002 ms/frame`**
- `@arcward/ui` `biome check` + `tsc --noEmit`: PASS.
- `@arcward/web` `biome check` + `tsc --noEmit` + `vite build` (0 warnings, 114 ms): PASS.
- `node tools/check/src/cli.ts`: layers, imports, determinism, task files PASS.
- Live Cloudflare Worker Preview verified in Chromium at
  `https://antigravity-ui-onboarding-1-arcward.kinlan-test.workers.dev/r/amber-hollow?flags=ui-onboarding-and-privacy`:
  - `crossOriginIsolated: true`, zero page errors.
  - Confirmed first-run telemetry notice open + `Privacy` pill persists after "Got it"
    dismissal and page reload, reopens to show "Turn off", closes cleanly on `Escape`
    (`CLOSED_BY_ESC: true`).
  - Confirmed fresh-start hint stepping ("Look up" -> "W A S D" -> "Hide hints"),
    persisted dismissal across reload, and `H` clean-view hide/restore pill.
  - Visually inspected initial and dismissed-pill screenshots.

## Review round 1

Addressed all 6 Copilot threads on PR #199:
- `PRRT_kwDOWKvz287BAvEO`: Captured arrival intent in `flag.configure(opts)` before boot
  rewrites `/` (plus `sessionStorage` marker on in-app `navigate()` for New world / class
  changes) so direct `/r/<ring>` links without a sector are classified as `shared` per
  design 31; removed the unreliable `sector`-based fallback in `controls-hint/panel.ts`.
- `PRRT_kwDOWKvz287BAvEg`: Supplied `navigate(path)` in
  `apps/web/src/flags/ui-onboarding-and-privacy.ts` preserving retained `?telemetry=off|on`
  query overrides when cookies are blocked.
- `PRRT_kwDOWKvz287BAvE1` & `PRRT_kwDOWKvz287BAvFp`: Updated both `setTelemetryConsent` in
  the web flag and the default consent path in `telemetry-notice/panel.ts` to write
  `?telemetry=off|on` when cookies are blocked AND delete any stale/conflicting
  `?telemetry=` parameter before reload even when the cookie check matches (with Chromium
  regression tests).
- `PRRT_kwDOWKvz287BAvFN` & `PRRT_kwDOWKvz287BAvFc`: Excluded `{ kind: 'sky' }` survey
  misses from `.aw-reticle-hit` and synced + invalidated `reticle/panel.ts` when aiming
  resumes so survey changes flushed while hidden never leave stale highlight state (with
  Chromium regression tests).
