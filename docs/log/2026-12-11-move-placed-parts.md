# 2026-12-11: move and adjust placed parts (#4833)

A first-time player could not move or adjust a part once placed. Only Remove (nearest part to
the player) and undo existed.

## What changed

- With Build on, aiming at a placed part shows "Stone wall · E to pick up · R to turn · Del to
  remove" under the reticle (`buildAdjustLabel`, `partIndexAtAim` in `apps/web/src/building/aim.ts`).
- E picks the part up: it leaves the ring and becomes the preview, keeping its kind and facing.
  B puts it down at the aim; Esc puts it back where it was (a second Esc closes Build). Closing
  Build, changing ring or stopping also puts it back, so a carried part is never lost.
- R turns the aimed part a quarter turn where it stands. With no part aimed at, R turns the
  preview as before.
- Del removes the aimed part. The Remove button takes the aimed part too, and falls back to the
  nearest part when none is aimed at.
- Ctrl+Z after a move takes the part back to where it was instead of deleting it. Every change
  goes through `store.save`, so saved and shared edits follow.
- E and Del are only taken when a part is aimed at; otherwise E stays the game's survey key.

## Choices made here (mine, open to change)

- Keys follow the issue's suggestion (E, R, Del).
- No 3D outline on the aimed part: the renderer has no highlight pass yet (same gap as the
  translucent preview, #4839). The reticle label names the part instead.

## Tests

`apps/web/src/building/adjust.test.ts`, written first and seen failing. Page flow checked without
a GPU: aim, turn, pick up, put back, move, remove. The in-world look of a carried part is the
same preview as placing, so it carries the same `needs-gpu-check` as #4832.
