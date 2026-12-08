---
id: ui-onboarding-and-privacy
title: "First-light onboarding hints, survey reticle, telemetry notice and automated a11y scan"
milestone: M1.5
wave: 4
package: packages/ui
owns:
  - packages/ui/src/panels/telemetry-notice/**
  - packages/ui/src/panels/controls-hint/**
  - packages/ui/src/panels/reticle/**
  - packages/ui/src/a11y.browser.test.ts
depends_on: [ui-polish, walking-skeleton]
critical_path: false
size: M
design: [30-accessibility.md, 31-onboarding.md, 32-telemetry-privacy.md]
---

## Goal

Deliver the first-five-minutes player onboarding and privacy chrome in `@arcward/ui` plus
an automated accessibility scan of the full overlay: a non-blocking plain-language
telemetry notice with an always-accessible privacy control (32), contextual dismissible
control and first-light hints (31), a high-contrast centre survey reticle (20/30), and an
automated WCAG 2.2 AA DOM audit test (30).

## Consumes

Polished overlay styles, `--aw-scale`, contrast media queries, focus boundary, and panel
discovery (`import.meta.glob('./panels/*/panel.ts')`) from `ui-polish`; real deployed page
and flag loader (`apps/web/src/flags/ui-onboarding-and-privacy.ts`) from
`walking-skeleton`; `telemetryEnabled` and `setTelemetry` from `@arcward/obs`
(`packages/obs/src/consent.ts`). Because `setTelemetry(on)` writes the `arcward_telemetry`
cookie and returns `true` requiring a document reload (so the browser drops its
`Reporting-Endpoints` header and `startHub` re-snapshots consent at boot), the overlay
invokes an additive optional host callback on `UiApi` (e.g. `setTelemetryConsent?(on: boolean): void`,
defaulting to calling `obs.setTelemetry(on)` and reloading via the host) and tells the
player the page will reload to apply the change — rather than assuming an `obs` sink can
silence reporting live without reload. If live mid-session silencing without reload is
desired later, that requires a separate `@arcward/obs` hub-control prerequisite first.
Any additive optional fields on `UiApi`/`UiState` stay backwards-compatible; if shared
worker messages are needed in `core`, open a separate `contract` PR. Does not touch
`packages/ui/src/panels/survey-readout/**` (owned by `survey-pointer`).

## Produces

Three self-contained panels discovered automatically by `mountUi`, plus an automated
accessibility test suite:

- `packages/ui/src/panels/telemetry-notice/panel.ts` (and browser test): short, plain-word
  first-run notice stating that performance and error telemetry is on by default (decision
  `2026-12-08-telemetry-on-by-default`), with a one-click "Turn off" action and a "Got it"
  banner dismissal persisted locally. Never blocks play or traps focus, respects Global
  Privacy Control (`Sec-GPC` / `navigator.globalPrivacyControl`) and stored opt-out state.
  Crucially, dismissing the first-run banner with "Got it" MUST NOT hide the ability to
  change telemetry later: the panel keeps a compact, keyboard-reachable "Privacy" trigger
  (or settings disclosure) permanently available in the overlay so players can reopen the
  telemetry toggle and turn telemetry off or back on at any time, even after dismissal and
  reload. Changing the toggle calls the host consent/reload callback and states clearly
  that the page reloads so both `obs` and browser `Reporting-Endpoints` update together.
- `packages/ui/src/panels/controls-hint/panel.ts` (and browser test): concise contextual
  one-line hints for fresh starts ("Look up", movement, survey) and shared-link arrivals
  (one-line controls hint, no scripted sequence, tracking open choice O3), each
  individually dismissible for good and hidden automatically in clean view (`H`).
- `packages/ui/src/panels/reticle/panel.ts` (and browser test): subtle, non-interactive
  centre aim reticle with dual-tone dark/light outline so it remains visible against both
  bright sky and dark terrain, high-contrast / `forced-colors` support, and automatic
  suppression when not in pointer-lock / explore aim or during clean view.
- `packages/ui/src/a11y.browser.test.ts`: automated accessibility scan of the mounted
  overlay (dev, release, collapsed, clean-view, and error states) verifying WCAG 2.2 AA
  rules (landmarks/headings, labels, roles, ARIA attributes, keyboard reachability, focus
  indicators, and colour contrast thresholds per 30-accessibility).

## Steps

1. Confirm whether any open choices in 30–32 (AC1 target standard, O3 shared-link hints,
   TP1/TP2 telemetry scrubbing) have newly accepted decisions; follow their documented
   recommendations otherwise.
2. Add browser tests first for `telemetry-notice` (including dismissing "Got it",
   simulating a remount/reload with persisted dismissal state, reopening the persistent
   privacy control, and opting out via the host callback), `controls-hint`, and `reticle`
   using the fake `UiApi` harness.
3. Implement each panel inside its own folder without editing shared lists or touching
   `survey-readout`.
4. Add `packages/ui/src/a11y.browser.test.ts` (if adding a test dependency such as
   `axe-core` is desired, open a separate `dependencies` PR first; otherwise implement
   deterministic DOM/ARIA/contrast checks directly in Vitest browser mode).
5. Switch on in the walking skeleton behind `?flags=ui-onboarding-and-privacy` via
   `apps/web/src/flags/ui-onboarding-and-privacy.ts` and verify on the Cloudflare preview
   URL.
6. Verify budgets (< 1 ms/frame total, < 0.2 ms per panel per frame) and record
   measurements in `docs/log/YYYY-MM-DD-ui-onboarding-and-privacy.md`.

## Definition of done

All unit, browser, and automated accessibility tests pass (`pnpm test ui`, `pnpm check`);
the first-run telemetry notice does not block play; dismissing "Got it" still leaves a
persistent privacy control reachable across reloads (covered by a browser test that
dismisses, remounts/reloads, reopens privacy controls, and opts out); toggling telemetry
invokes the `obs.setTelemetry` + host reload contract (or a landed live-opt-out
prerequisite) and respects Global Privacy Control; hints are dismissible and non-intrusive
on both fresh start and shared links; reticle is legible on light and dark backdrops;
overlay stays under 1 ms/frame total and under 0.2 ms per panel; verified on the preview
URL behind `?flags=ui-onboarding-and-privacy`.

## Out of scope

Server-side `Reporting-Endpoints` header omission and Worker cookie handling (already
handled in collector / `app-shell`); live mid-session `obs` hub teardown without document
reload (requires a separate `@arcward/obs` task if wanted later); survey distance/material
raycasting (`survey-pointer`); atlas, journal, and returning-player recaps (20/31, later);
HTML-in-canvas (later).
