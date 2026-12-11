# Sidekicks see a picture with every plan

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul

## Context
Choice SK1 in `docs/design/39-ai-sidekicks.md`: how a sidekick understands the world. Options
were bound references plus structured perception with pictures only on request (the
recommendation), also a picture with every plan, or pictures first.

## Decision
Every plan gets a small picture of the scene as well as the bound references and structured
perception. Geometry ("this area", distances, heights) is still resolved by the sim; the
picture adds what text perception misses (what things look like, what is in view).

## Consequences
- Each plan takes a small frame capture (render worker, 256 to 512 px, WebP) and feeds it
  to a multimodal brain. Brains without image input (the no-model grammar, some cloud models)
  skip it.
- GPU cost per plan goes up: on-device image input needs the GPU while the game renders.
  The GPU-contention measurement task now also measures capture plus image prompts, and the
  capture size steps down with the quality tier.
- Security (section 9): a picture can carry shapes other players built into the world. On
  shared worlds the capture hides other players' authored content (builds, markings, cairns,
  avatars) unless the owner asks about them, and the picture can never widen the tools
  allowed for a plan: those are fixed from the owner's own command before the picture is read.
