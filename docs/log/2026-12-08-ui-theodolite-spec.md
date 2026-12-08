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

## Review round 1

Addressed all 3 Copilot spec threads on PR #218:
- `PRRT_kwDOWKvz287BBIhI`: Explicitly labelled `state.address.look` output as an
  approximate live camera compass rather than the exact surveyed target ray, and moved
  atomic survey-time `SurveyResult.look` to `Out of scope` (`contract` PR prerequisite).
- `PRRT_kwDOWKvz287BBIhr`: Replaced the `0.60` scrim minimum (which drops `--aw-dim` to
  `3.17:1` on white) with a contrast-derived floor (`0.74`–`0.88` or accompanying palette
  adjustment) verified >= 4.5:1 against both `#ffffff` and `#000000` backdrops at both
  `sceneLuminance: 0` and `sceneLuminance: 1`.
- `PRRT_kwDOWKvz287BBIh4`: Replaced solar elevation with `@arcward/light` `lightAt(...)`'s
  `sunVisible` and `skyLight` values so interim luminance works across shadow-square,
  orbital, and artificial lighting schemes.
