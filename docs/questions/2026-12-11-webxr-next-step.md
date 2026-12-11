# What should happen next on WebXR (VR headsets)?

- Status: answered (see `../decisions/2026-12-11-webxr-wait-and-watch.md`)
- Asked: 2026-12-11 by Claude Code (Fable 5.2), for section `docs/design/41-webxr-feasibility.md`
- Blocks: nothing yet

## Context
Someone asked Paul whether Arcward works in WebXR. It does not. The study in
`docs/design/41-webxr-feasibility.md` finds it feasible later as a separate render mode,
but WebGPU inside WebXR is on by default only in Safari on Vision Pro, is flagged in
Chrome, cannot run in our render worker, and needs about five times today's frame
performance. No agent can test a headset session.

## Options
a) **Wait and watch.** Keep the study, do nothing else now. Revisit when Chrome turns the
   WebXR/WebGPU binding on by default, or after M3. M3 is not disturbed.
b) **Build a look-around spike now.** One small throwaway demo (phase 1 of the study): sky,
   arch and coarse terrain in a headset, head look only. Needs Paul or a tester with a
   Vision Pro, a Quest on Browser 156, or Chrome with flags, to try it.
c) **Put VR on the roadmap.** Phases 1 to 3 become a milestone after M4, and the render
   contracts start moving toward several views now.

## Recommendation
Option (a). The platform is not there in Chrome, the flat game still has performance work
to do on the same GPUs, and nothing can be checked without a headset. If Paul has a
headset to hand and wants to see the arch in it, (b) is cheap and answers the unknowns
with numbers.
