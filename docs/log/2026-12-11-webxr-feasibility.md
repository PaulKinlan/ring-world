# 2026-12-11: WebXR feasibility study

Tool: Claude Code (Fable 5.2), thread "Assess WebXR support feasibility".

## Why

Paul (2026-12-11): someone on Twitter, who may work on Vision Pro at Apple, asked whether
Arcward works with WebXR. Paul did not know, does not want special Safari work that costs
functionality, and asked for a plan on whether WebXR is feasible. Study and plan only, no
implementation.

## What was done

- Checked the current state of WebGPU inside WebXR on Vision Pro, Quest, Android XR and
  desktop Chrome from primary sources where they exist (Apple and Meta release notes, the
  binding draft's source, Chrome Platform Status), and whether any of it runs in a worker.
- Read the renderer for what a headset would need: `packages/render/src/frame/renderer.ts`,
  `worker.ts`, `frame/view.ts`, `frame/pacing.ts`, `frame/hifi-targets.ts`,
  `device/device.ts`; `packages/core/src/frame-uniforms.ts`, `render-pass.ts`, `budgets.ts`;
  `packages/input`; design sections 14, 21, 26, 30.
- Wrote `docs/design/41-webxr-feasibility.md` (verdict, platform table, code findings,
  risks, phased plan, sources) and the question `docs/questions/2026-12-11-webxr-next-step.md`.
- `docs/design/26-input-and-devices.md`: the VR row now points at section 41.

## Findings in one paragraph

Not working today and not a flag away. Raw WebGPU means the only route is `XRGPUBinding`,
which is on by default only in Safari on visionOS (26.2), newly added in Quest Browser 156,
and flagged in Chrome. WebXR is main-thread only, so the render worker cannot host it. The
frame contract is single-view with per-frame temporal history, and a headset needs about
five times the pixel throughput. The HUD is DOM, which is invisible in VR. Feasible later
as its own mode, in four phases.

## Not checked

- No headset was available: nothing was run in WebXR. Agents cannot test this (the IWER
  emulator has no `XRGPUBinding`).
- Whether Quest Browser 156 has WebGPU in WebXR on for everyone.
- Whether Arcward's flat build runs in Safari at all.
- Whether a paired game controller is readable in a visionOS immersive session.
- The frame-time gap is arithmetic from budgets and pixel counts, not a measurement.

## Outcome

Paul chose "Wait and watch" on the card (17:17 UTC): decision
`2026-12-11-webxr-wait-and-watch`. Nothing is built.

## Checks

Docs only; no code changed.
