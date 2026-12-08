# Gamepad in the first prototype (M1)

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul ("probably should include game pad", in the input build thread)

## Context
Choice I2 in `docs/design/26-input-and-devices.md`: gamepad in the step 3 prototype, or
keyboard and mouse first with gamepad in the next step (the recommendation). The task
`input` (issue #16) listed gamepad as out of scope.

## Decision
Gamepad support ships in M1, in the same `input` task and package, alongside keyboard and
mouse. It uses the standard mapping only and writes into the existing `InputSnapshot`
fields, so the shared layout in `@arcward/core` does not change.

## Consequences
- Left stick adds to the move axes, right stick adds to the look totals (as if it were
  mouse movement), buttons bind as `Pad<n>` codes like keys, and d-pad up/down step fly
  speed through the wheel total.
- The main thread polls pads on animation frames, but only while a pad is connected.
- Dead zone, look speed and curve are options now; settings UI for them comes with the
  remapping and accessibility work (26, 30). Button glyphs per pad are not built yet.
- Sim and render cannot tell a pad from a mouse. If a later feature needs that (for
  example aim assist), it needs a contract change.
