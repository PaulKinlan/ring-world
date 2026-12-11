# WebXR: wait and watch, build nothing now

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 17:17 UTC, decision card "Choose what happens next on WebXR for Arcward" (option "Wait and watch"); written up by Claude Code (Fable 5.2)

## Context

The feasibility study (`docs/design/41-webxr-feasibility.md`) found WebXR feasible later as
a separate render mode, but blocked today: WebGPU inside WebXR is on by default only in
Safari on visionOS and flagged in Chrome, WebXR cannot run in the render worker, and a
headset needs about five times today's frame throughput. No agent can test a headset.
Question: `docs/questions/2026-12-11-webxr-next-step.md`.

## Decision

Keep the study and build nothing for WebXR now (phase 0 of the study). Revisit when Chrome
turns the WebXR/WebGPU binding (`XRGPUBinding`) on by default, or after M3, whichever
comes first.

## Consequences

- No spike, no `?flags=xr`, no stereo work, no task issues. M3 is not disturbed.
- VR stays "not planned" in `26-input-and-devices.md`.
- When render contracts change for other reasons, prefer shapes that do not assume one
  view, where that costs nothing.
- Signals to watch: `XRGPUBinding` on by default in Chrome; Quest Browser's WebGPU in
  WebXR out of experimental; WebXR in workers (immersive-web/webxr issue 1102).
- Do not ask Paul again until one of those signals changes or M3 closes.
