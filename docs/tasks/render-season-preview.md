---
id: render-season-preview
title: "Draw the view at any day of the year, from keyframes"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/season-preview/**
depends_on: []
critical_path: false
size: M
design: [59-watch-a-year-pass.md]
---

## Goal

The renderer can show the current view as it would be at another day of the year, by preparing keyframes of season-dependent state and cross-fading between them.

Idea G9 (Watch a year pass). Flag-only (`?flags=year-scrub`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The season phase inputs of the plant, ground cover, snow and water passes (`packages/render/src/ecology`, `vegetation-look`, `weather`); the viewing-time override photo mode already uses.

## Produces

- `SeasonPreview` with `prepare(dayOfYear)`, `ready(dayOfYear)`, `show(dayA, dayB, mix)`.
- Budget: preparing one keyframe under 150 ms spread over frames with no frame over budget; showing costs under 0.3 ms hero GPU.

## Steps

1. Tests first: `show(d, d, 0)` equals the normal frame for today's date; leaving the preview restores every uniform.
2. Build; workbench page with a year dial.

## Definition of done

Tests and budgets pass; a twelve-frame contact sheet of one view through a year is in the log. **Needs a real GPU:** the fade has no popping.

## Out of scope

The dial and the clip.
