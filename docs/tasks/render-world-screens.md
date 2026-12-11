---
id: render-world-screens
title: "Draw screens as lit, readable quads in the scene"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/world-screens/**
depends_on: [ui-world-screen-surface]
critical_path: false
size: M
design: [44-screens-in-the-world.md]
---

## Goal

Up to eight screens are drawn in the world as emissive panels with correct depth, a little reflection, and a cost that falls to nothing with distance.

Idea W4 (Screens in the world). Flag-only (`?flags=world-screens`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The texture source from `ui-world-screen-surface`; pass conventions in `packages/render` (`PASS_ORDER`, the pass README); the survey ray.

## Produces

- `WorldScreensPass` with `setScreens([{ id, pose, sizeM, texture }])`.
- `hitScreen(ray)` returning `{ id, u, v }` for input.
- Budget: 0.15 ms hero GPU with four screens in view.

## Steps

1. Tests first: a screen behind terrain is hidden; `hitScreen` returns the right `u, v`; zero screens costs zero draws.
2. The pass, the mip and distance fade, the hit test.
3. Workbench page with three screens at different distances.

## Definition of done

Tests and budget pass; workbench screenshots in the log. **Needs a real GPU:** text is readable at arm's length at 1440p and does not shimmer when moving.

## Out of scope

What the screens show.
