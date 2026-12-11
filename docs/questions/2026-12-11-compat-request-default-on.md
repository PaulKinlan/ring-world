# Should the compatibility check run for every visitor whose WebGPU fails?

- Status: answered (see ../decisions/2026-12-11-compat-request-on-by-default.md)
- Asked: 2026-12-11 by Claude Code (Fable 5.2), for task `web-compat-request` (#4918)
- Blocks: the week of data that choice RM1 (build a compatibility level) waits for

## Context

`?flags=compat-request` (PR 5011) asks for a compatibility-mode adapter only after the
renderer has failed for want of an adapter or a device, records the answer
(`web.gpu.compat`, `web.gpu.compat_only`) and adds one line to the help panel. The task
file says to ask for it to be on by default. The audit
(`docs/perf/2026-12-compat-audit.md`) recommends deciding RM1 on that data.

## Options

a) Turn it on by default. Every visitor whose WebGPU fails is asked once; a week of data
   shows how many a simpler level would rescue.
b) Keep it behind the flag. Only links that carry the flag record anything, so there is
   no real count.
c) Ask again after the audit. Nothing changes now.

## Recommendation

a). It runs only after a failure, draws nothing, and its count is what RM1 needs. Asked
as a card in the thread "Build wider machine support" on 2026-12-11; the flag default is
unchanged until Paul answers.
