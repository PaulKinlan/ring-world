---
id: render-arch-telescope
title: "The telescope eyepiece: the arch magnified, with the far place drawn in"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/arch-telescope/**
depends_on: [worldgen-telescope-patch]
critical_path: false
size: M
design: [54-the-arch-telescope.md]
---

## Goal

An eyepiece view that magnifies the sky and draws the patch at its centre as lit, hazed terrain, smoothly from 4 to 200 times.

Idea G4 (The arch telescope). Flag-only (`?flags=arch-telescope`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The sky and arch rendering inputs; `TelescopePatch`; the light at a far place from `packages/light`.

## Produces

- `ArchTelescopePass` with `setView({ dir, zoom, patch })`, drawing into a circular inset.
- Budget: 0.4 ms hero GPU while open, zero when closed.

## Steps

1. Tests first: closed costs zero draws; the patch is lit as night when the far place is in shadow.
2. Build; workbench page with a zoom slider.

## Definition of done

Tests and budget pass; workbench screenshots at 4, 40 and 200 times. **Needs a real GPU:** the zoom is smooth and the join between arch and patch is not visible.

## Out of scope

Controls and pinning.
