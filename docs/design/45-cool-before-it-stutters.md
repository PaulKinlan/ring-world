# 45. Cool before it stutters (idea W5)

Status: **the signal is recorded by default (flag `web-pressure-signal`, #4902, log
`docs/log/2026-12-11-web-pressure-signal.md`); the rule is not built.** Idea W5 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

On a laptop that is heating up, the game quietly drops one quality level before the fan screams and the frame rate collapses, and steps back up when the machine has recovered. The player who picked a level by hand is never overridden.

## How it works

- The Compute Pressure API reports the machine's CPU pressure as one of four states: nominal, fair, serious, critical. It shipped in Chrome 125 on desktop and works in dedicated workers.
- A small observer samples it once a second and publishes it as a metric next to frame times, so the two can be compared in the admin dashboard before any rule acts on it.
- The rule, only in automatic quality: `serious` for 10 seconds steps down one level; `critical` for 3 seconds steps down two. Stepping back up needs `nominal` or `fair` for 60 seconds and the frame time headroom the existing governor already requires. It feeds the four-level governor (`apps/web/src/four-tier-quality`, issue #4603) as one more input.
- First the signal is recorded for a week with no rule. The rule is turned on only if pressure rises before frame time does in the recorded sessions.

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/four-tier-quality` and `apps/web/src/quality.ts`: the quality levels and the stepping-down logic.
- `packages/obs` and the collector: metrics.
- The M1 MacBook findings (`docs/perf`, issues #4572 to #4575).

## Limits and risks

- The signal is CPU pressure. Arcward is mostly GPU-bound, and Chrome may expose only the `cpu` source, not `thermals`. It may not lead frame drops at all; that is why recording comes first.
- Not available on Android Chrome at the time of writing; phones keep the existing governor.
- Other programs raise pressure too. That is fine: the machine is busy whoever is to blame.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| CP1 (decided 2026-12-20: record only, no governor, `2026-12-20-no-pressure-governor`) | Act on the signal, or only record it | Record first, act if it leads frame drops |
| CP2 | Tell the player when it steps down | A one-line note, same as the existing lighter-graphics offer |

## Flag and tasks

Flags: `web-pressure-signal` records the signal (built, on by default since 2026-12-11,
decision `2026-12-11-pressure-recording-on-by-default`; `?flags=no-web-pressure-signal` is off); `?flags=pressure-governor`
is for the rule. Chrome exposes only the `cpu` source (checked 2026-12-11). 2 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `web-pressure-signal` | `apps/web` | S | 1 | Record compute pressure next to frame times |
| `web-pressure-governor` | `apps/web` | S | 1 | Step quality down on sustained pressure, in automatic mode only |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
