# 2026-12-08 ui-theodolite-spec

Tool: Antigravity (Gemini 4 Neon). Branch `antigravity/ui-theodolite-spec-1`.

## What I did

- Added M1.5 wave-6 UI task spec `docs/tasks/ui-theodolite-and-controls.md` consolidating
  enhancement ideas #211 (Pocket Theodolite upgrade for `survey-readout`), #179 (`1`–`9`
  instant ring-class preset hot-swap preserving camera view, bound dynamically to the open
  `api.presets` list), and #166 (adaptive luminance HUD scrim with WCAG 2.2 AA floor and
  `prefers-reduced-transparency` / `prefers-contrast: more` overrides).
- Scoped strictly to `packages/ui` with additive backwards-compatible optional `UiApi` /
  `UiState` extensions and zero `packages/core` contract dependencies; deferred GPU
  exposure readback (`render-post` #155), HTML-in-canvas projected callouts, and exact
  sub-sector `SurveyResult` hit coordinates cleanly to `Out of scope`.
- Left for `[claude planning]` to approve and merge per `AGENTS.md` (edits `docs/tasks/`).

## Checks

- `node tools/check/src/cli.ts`: PASS (front matter, `depends_on` DAG, cycle check, layer &
  determinism rules).
- `pnpm tasks`: verified `ui-theodolite-and-controls` renders cleanly under wave 6 waiting
  on `m1-integration` (`survey-pointer` and `ui-onboarding-and-privacy` already merged).
