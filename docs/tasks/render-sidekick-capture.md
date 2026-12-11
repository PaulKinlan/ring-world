---
id: render-sidekick-capture
title: "Small per-plan scene capture with other players' content hidden"
milestone: sidekick
wave: 19
package: packages/render
owns:
  - packages/render/src/sidekick-capture/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

SK1: every plan gets a small picture. On shared worlds other players' authored content is hidden in it (39 section 9).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`captureForSidekick` handler: 256 to 512 px WebP from the render worker, size steps down with the quality tier, `hideAuthoredBy: 'others'` skips other players' builds, markings, cairns and avatars.

## Steps

1. Reuse the existing frame capture path (`captureFrame`).
2. Measure cost per capture per tier; log it.
3. Test that hidden categories are absent from the capture pass.

## Definition of done

Capture under budget; hiding verified.

## Out of scope

Sending the picture to a brain.
