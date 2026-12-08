# 2026-12-08: survey-pointer (what is that and how far)

Tool / model: Antigravity (Gemini 4 Neon High).
Task: `docs/tasks/survey-pointer.md`, issue #38, PR #198.

## What I did

- `packages/sim/src/survey/arch.ts`: exact float64 ray-to-ring-cylinder intersection
  (`intersectRingArch`) in the camera's local orthonormal frame (`x = +s`, `y = +u`, `z = +h`)
  using cancellation-free `c = h * (h - 2R)` and Vieta's formula (design 21 rule 5, design 01),
  plus `viewDirection(yaw, pitch)` and `sectorNameAt(spec, absSM, uM)` implementing the
  accepted signed-`j` sector grid geometry (`docs/decisions/2026-12-08-sector-grid-geometry.md`).
- `packages/sim/src/survey/survey.ts`: `surveyView(ctx, view)` casts against full-detail
  terrain via `raycastGround` up to `groundSurveyRangeM(spec)` (`clamp(0.01 * radiusM, 2 km, 50 km)`);
  if that misses, intersects the ring cylinder and queries `sampleCoarse(ctx, sNorm, uNorm)`
  for the arch sector, material and distance; otherwise returns `{ kind: 'sky' }`.
- `packages/sim/src/survey/system.ts`: auto-discovered `survey` system (`order: 200`),
  lazily building and caching `RingContext` per `RingSpec` in a `WeakMap` and emitting
  `{ v: 1, type: 'survey', ...result }` to `world.outbox` on the rising edge of
  `INPUT_BUTTONS.survey` (E / gamepad X).
- `packages/ui/src/panels/survey-readout/format.ts` & `panel.ts`: replaces the placeholder
  `survey-readout` slot with a crisp, accessible readout panel showing sector, target kind
  (`Ground` / `Arch` / `Sky`), surface material (`Water`, `Sand`, `Grass`, `Rock`, `Snow`,
  `Foundation`, with fallback for future ids), and distance formatted via `@arcward/ui`'s
  shared `formatLength` (`m`, `km`, `million km`). Stays empty (hidden via `.aw-panel:empty`)
  when `state.survey === null`, announces updates via `role="status" aria-live="polite"`, and
  provides an accessible `Clear` button.
- `apps/web/src/flags/survey-pointer.ts`: walking-skeleton feature flag (`?flags=survey-pointer`,
  per `docs/ops/skeleton.md` and decision `2026-12-08-rr5-early-skeleton-and-deploy`) that
  dynamically loads `@arcward/ui`'s `survey-readout` panel and feeds it sim's `survey` messages
  on the deployed preview URL.

## Measurements

Measured locally on macOS (Node 22 + Chromium):
- `ui panel survey-readout`: **0.0001 ms per frame** (budget 0.2 ms/panel).
- Whole `@arcward/ui` overlay: **0.078 ms per update pass, 0.0052 ms per frame** (budget 1 ms).
- `sim tick (clock + fly)` with `player` and `survey` auto-discovered: **0.59 µs** (budget 0.5 ms).
- `player controller tick (hilly ground)`: **6.87 µs** (budget 0.3 ms).
- Arch distance formula precision across all 5 ring presets (`great`, `orbital`, `small`,
  `bishop`, `tuned`) at φ = 30°, 60°, 90°, 120°, 180°: relative error **< 1e-12** against
  `2 * r * sin(phi / 2)` from `docs/design/01-physics-and-scale.md`.

## Tests

- `packages/sim/src/survey/survey.test.ts` (5 tests): `2 * r * sin(phi / 2)` across all 5
  presets; sideways rim miss -> `{ kind: 'sky' }`; wrapping forward and backward across `s = 0`;
  ground hits matching `raycastGround` distance, material and sector; `discoverSystems()` order
  and rising-edge-only `survey` outbox emission.
- `packages/ui/src/panels/survey-readout/format.test.ts` (3 tests): all M1 materials + unknown
  id fallback; `m`/`km`/`million km` distance formatting; `ground`/`arch`/`sky` readouts.
- `packages/ui/src/panels/survey-readout/panel.browser.test.ts` (2 tests): hidden empty initial
  state; ground/arch/sky DOM updates and `Clear` button reset.
- `@arcward/sim` (13 files, 64/64 tests incl. Chromium) and `@arcward/ui` (11 files, 50/50 tests
  incl. Chromium), plus `@arcward/web` typecheck, lint, and Node tests all passed locally; full
  CI suite verified on GitHub Actions `check`.

## Review fixes & follow-up (PR #198)

- Clipped `surveyView`'s ground raycast in `packages/sim/src/survey/survey.ts` to the ring's
  `[-widthM/2, +widthM/2]` band (`bandRaySpan`) and rejected any hit outside `±widthM/2`,
  preventing outward rays near a rim from hitting extrapolated terrain outside the ring. Added
  rim-clipping regression tests in `packages/sim/src/survey/survey.test.ts`.
- Filed `found` issue #204 (`sim: wire worldgen groundFor(ctx) and safePlacement into player
  controller and worker setRing`) for the out-of-scope `packages/sim/src/player/**` + `worker.ts`
  terrain wiring so player movement and survey share the generated height field once wired.
