# 2026-12-11: Build places where the player aims, with a preview (#4832)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

## What changed

Build used to place a part at the player's own position (under or behind the first-person
camera), with no preview, and repeated presses stacked parts in the same cell.

- `apps/web/src/building/aim.ts` (new, pure): `resolveBuildAim` casts the view ray onto the
  terrain with `digRaycastView` (reach `BUILD_REACH_M` = 12 m) and snaps the hit onto the build
  grid. If the player is not looking at ground in reach (looking ahead, up, or over a slope
  that falls away) it tries steeper pitches (`BUILD_AHEAD_PITCHES_RAD`) so the part goes on the
  ground a few metres in front of them. States: `ok`, `occupied`, `window`, `limit`,
  `no-ground`, `unknown`.
- `apps/web/src/building/boot.ts`:
  - Place (button and B) calls `placeAtAim()`: the part goes to the aim target, or is refused
    with the reason. `unknown` (no view direction or no terrain context) falls back to the
    player's position as before.
  - Preview: while the Builder Kit is open and the target is free, one extra part is sent to
    the renderer at the target (same kind and rotation). It is never stored, counted or sent
    to `BUILDING_RENDER_EVENT` listeners. The aim is refreshed on the shared animation loop
    (every 50 ms) and the batch is re-sent only when the target, part or rotation changes.
  - Reticle at the screen centre with a label above it: green square "B to place stone wall
    here · R to turn it"; red dashed circle with a cross and the reason when blocked; a tick and
    "Stone wall placed · Ctrl+Z to undo" for 2.6 s after placing. Shape and words carry the
    state, not only colour. Hidden in Clean View; reduced-motion and forced-colours rules.
  - No stacking: the same part with the same rotation in the same cell is refused. A different
    part (roof over wall) or a turned one (corner) may share a cell.
  - The Builder Kit's "ready / reason" line now reflects the aim.
- Telemetry: `building.part.blocked { kind, reason }`.

## Proposed decisions (reversible, mine)

- Reach is 12 m, and a miss falls back to "on the ground in front of you" rather than
  refusing. Reason: the tester is not a gamer; "look down first" is one more thing to learn.
- The preview is drawn as a normal solid part, not a translucent green/red ghost. The building
  render pass has no per-instance alpha, and its tint arrays cannot be set for one instance
  without overriding the defaults of all the others. The reticle carries the can/cannot state.
  Follow-up issue filed for a real ghost material in `packages/render`.

## Checked

- `pnpm vitest run src/building src/flags/building`: 35 tests pass, including the new
  `aim.test.ts` (targets ahead and on the grid, follows yaw, horizon/sky/slope fallback,
  duplicate blocked, bridge sends a preview and removes it, no stacking).
- In the page (headless Chromium, no GPU): Build opens with the green reticle and label; B
  places and shows the confirmation; B again shows "There is already a stone wall here" and
  adds nothing.
- Not seen here: the in-world preview part on a real GPU. Software WebGPU ran out of memory
  twice in this container. The pull request carries `needs-gpu-check` for that.

## Left for later

- Dug terrain: the ray uses the generated ground, not dig edits.
- Picking, moving and removing the aimed-at part is #4833.
- `render-bridge.browser.test.ts` now gives its stub view no look direction, so it still tests
  placement at the player's position (the `unknown` fallback).
