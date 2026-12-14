# A2: 3D panning is our own, in the audio worklet

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (choice card in the "Get ready for launch" project thread: accept the documented recommendations for all open design choices)

## Context
Open choice A2 in [`docs/design/25-audio.md`](../design/25-audio.md): Spatial audio: our own panning in the worklet, or the browser's PannerNode beside it. It had been the working default since the design was written, without a decision record (gap audit 2026-12-11, launch checklist #4856).

## Decision
Our own panning in the worklet: a simple stereo and distance model first, head-related (HRTF) panning later. One audio path, in our control.

## Consequences
- Design 25 treats A2 as decided; work follows this record.
- It can be reopened only by a new decision record that supersedes this one.
