---
id: ui-world-screen-surface
title: "One host for HTML drawn into a texture, with a plain-panel fallback"
milestone: ideas
wave: 28
package: packages/ui
owns:
  - packages/ui/src/world-screens/**
depends_on: []
critical_path: false
size: M
design: [44-screens-in-the-world.md]
---

## Goal

A single module turns an HTML element into a texture the renderer can sample, keeps it up to date, forwards pointer and keyboard input to it, and falls back to a normal panel where the platform feature is missing.

Idea W4 (Screens in the world). Flag-only (`?flags=world-screens`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The current HTML-in-canvas explainer and origin trial notes; the existing use in `packages/ui/src/panels/survey-callouts`.

## Produces

- `createWorldScreen({ element, widthPx, heightPx })` returning `{ id, supported, textureSource, pointerAt(u, v, type), focus(), blur(), dispose() }`.
- A written finding in the log: the supported route from element to the render worker's device, its cost per update, and which Chrome versions it was tried on.
- Fallback: `openAsPanel()` showing the same element as an ordinary panel.

## Steps

1. Read the explainer and trial notes; write down the current API in the log.
2. Tests first: unsupported browsers report `supported: false` and open the panel; pointer positions map to the right element; dispose removes the element.
3. Build the host; measure update cost for a 512 by 384 screen.
4. If no route fits a 0.3 ms budget per updated screen, stop and report on the issue before the dependent tasks start.

## Definition of done

Tests pass; the finding is in the log; a workbench page shows one element as a texture on a spinning quad in a Chrome with the feature on.

## Out of scope

Drawing in the world (`render-world-screens`); any particular screen.
