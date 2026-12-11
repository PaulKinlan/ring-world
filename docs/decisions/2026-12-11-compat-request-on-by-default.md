# The compatibility check runs for every visitor whose WebGPU fails

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:38 UTC, on a card in the thread "Build wider machine support" (option "Turn it on by default"); proposed by Claude Code (Fable 5.2)

## Context

`compat-request` (#4918, PR 5011) asks for a WebGPU compatibility-mode adapter only after
the renderer has failed for want of an adapter or a device, and records the answer. Behind
a flag it records nothing from real visitors. The renderer audit
(`docs/perf/2026-12-compat-audit.md`) recommends deciding choice RM1 of design 50 (build a
compatibility level) on a week of that data. Question:
`docs/questions/2026-12-11-compat-request-default-on.md`.

## Decision

The flag `compat-request` is on by default. `?flags=no-compat-request` turns it off. Not
chosen: keeping it behind the flag; asking again after the audit.

## Consequences

- Every visitor whose renderer fails with "no adapter" or "no device" sends one
  `web.gpu.compat` event, and `web.gpu.compat_only` counts those a compatibility level
  would rescue. Those visitors also see the line "Your machine can run a simpler kind of
  WebGPU. We do not support it yet." on the help panel.
- Nothing changes on a machine where the renderer starts.
- RM1 is looked at again on or after 2026-12-18, with
  `pnpm -s logs events --remote --name 'web.gpu.compat' --since 7d --json`.
