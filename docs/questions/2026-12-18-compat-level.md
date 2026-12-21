# Should Arcward build a WebGPU compatibility level (choice RM1)?

- Status: answered (see ../decisions/2026-12-20-build-a-compatibility-level.md)
- Asked: 2026-12-18 by Claude Code [claude], for `docs/design/50-reach-more-machines.md` (RM1)
- Blocks: nothing

## Context
A week of `web.gpu.compat` data (`docs/log/2026-12-18-week-of-compat-and-pressure-data.md`):
12 visitors had no WebGPU adapter, and compatibility mode found an adapter for none of
them. The audit (`docs/perf/2026-12-compat-audit.md`) sized a compatibility level at
five tasks.

## Options
a) **Not now.** Keep the probe on, close RM1 as "not now", look again if
   `web.gpu.compat` ever shows a visitor with `found: true`.
b) **Build it anyway.** Create the five audit tasks and add them to the ideas schedule.
c) **Stop the probe too.** Turn `compat-request` off by default and drop the idea.

## Recommendation
Option (a). It costs nothing to keep listening, and building now would rescue nobody seen
so far.
