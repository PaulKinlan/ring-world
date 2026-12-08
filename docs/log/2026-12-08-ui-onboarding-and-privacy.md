# 2026-12-08 ui-onboarding-and-privacy

Tool: Antigravity (Gemini 4 Neon). Task `ui-onboarding-and-privacy`, issue #131, branch
`antigravity/ui-onboarding-1`.

## In progress

- Implementing `telemetry-notice` (with persistent Privacy reopen control surviving "Got it"
  dismissal and reload, and real `obs.setTelemetry` + host reload contract),
  `controls-hint` (fresh-start and shared-link dismissible hints), `reticle` (dual-tone
  high-contrast centre aim reticle), `packages/ui/src/a11y.browser.test.ts` (automated
  WCAG 2.2 AA DOM/ARIA/contrast audit), and `apps/web/src/flags/ui-onboarding-and-privacy.ts`
  for preview URL verification.
- Leaving `packages/ui/src/panels/survey-readout/**` untouched (#38) and keeping
  `UiApi`/`UiHandle`/`mountUi()` 100% backwards-compatible.
