# 50. Reach more machines (idea W10)

Status: **both tasks done, no compatibility level built.** The check is on by default
(flag `compat-request`, #4918, decision `2026-12-11-compat-request-on-by-default`) and the audit report is
`docs/perf/2026-12-compat-audit.md` (#4919): 81 of 88 default-on passes fail today, for
three reasons, and the fixes are about two small and two medium tasks. Originally a proposed design. Idea W10 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

People whose machine cannot run full WebGPU today, as the first playtester's Linux setup could not, get the game at a reduced level instead of an error page. This design does not promise that yet: it finds out what it would take.

## How it works

- Chrome shipped WebGPU compatibility mode in early 2026 (Chrome 146, Android first): a slightly restricted WebGPU that can run on older graphics APIs (OpenGL ES 3.1, Direct3D 11). A page opts in by asking for an adapter with `featureLevel: 'compatibility'`.
- It is still raw WebGPU, so it fits the hard requirement. But our renderer was written against full WebGPU and will break some of the restrictions.
- Step one costs little and is useful whatever happens next: when the normal adapter request fails, try the compatibility request and record whether it would have worked. That tells us how many real visitors this would rescue.
- Step two is an audit: run the renderer with compatibility limits switched on (a full-WebGPU machine can do this, so agents can run it) and list every validation error by pass. The output is a report with a size estimate, and a recommendation: build a "compatibility" level below Low, or not.
- The audit's answer (2026-12-11, `docs/perf/2026-12-compat-audit.md`): worth building if a week of `web.gpu.compat` data shows visitors it would rescue; today compatibility mode means older Android phones, not the Linux laptop of the first playtester.
- Building that level is not planned here. Its tasks are written after the audit, if Paul says go.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/render/src/device/device.ts`: the adapter request.
- `apps/web/src/gpu-help`: the help shown when WebGPU fails (playtest issue).
- `apps/web/src/four-tier-quality`: where a new lowest level would sit.

## Limits and risks

- The restrictions (for example on texture view kinds, some texture formats and how many storage buffers a shader stage may use) may cut deep into the M1.5 pipeline. The audit exists to find that out before anyone commits.
- Machines that only have compatibility mode are slow. The level they get would be well below today's Low.
- Where compatibility mode is available (Android first; Windows and ChromeOS were still being explored) must be re-checked when the audit runs.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| RM1 (decided 2026-12-20: build it, `2026-12-20-build-a-compatibility-level`) | Build a compatibility level | Decide after the audit (done) and a week of data on how many visitors it would rescue (collecting since 2026-12-11; look again on or after 2026-12-18) |

## Flag and tasks

Flag: `?flags=compat-request`. 2 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `web-compat-request` | `apps/web` | S | 1 | When full WebGPU fails, find out whether compatibility mode would work |
| `render-compat-audit` | `packages/render` | M | 1 | Audit the renderer against WebGPU compatibility mode |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
