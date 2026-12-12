# Finding your way in `docs/`

This folder is written by many agents at once, so it has almost no index files on purpose
(`design/09-parallel-development.md`): you find things by listing a folder or searching
it, not by reading a table someone has to keep up to date. This page says what each
folder is for and how to find what is current.

## What goes where

| Folder | One file per | Named | Changes |
| --- | --- | --- | --- |
| `design/` | design topic | `NN-topic.md` (numbered sections) | Edited as the design changes; code that departs from the design updates it. |
| `plan/` | whole-project milestone plan | `YYYY-MM-DD-topic.md` | Rarely; later plans extend earlier ones and say so at the top. |
| `tasks/` | task (the spec) | `<task-id>.md` | Fixed once claimed; follow-ups are new tasks. Format: `tasks/README.md`. |
| `questions/` | question for Paul | `YYYY-MM-DD-topic.md` | Status line moves from `open` to `answered`. Format: `questions/README.md`. |
| `decisions/` | decision | `YYYY-MM-DD-topic.md` (`0001` to `0013` are older) | Add-only; a new record supersedes an old one. |
| `log/` | working session | `YYYY-MM-DD-topic.md` | Add-only; never edit another session's log. Real-GPU results go in `log/gpu/`. |
| `ops/` | running system | `topic.md` | Edited when the system changes. |
| `shaders/` | shader family | `NN-topic.md` | Edited with the shader. |
| `reviews/` | review, audit, or single-track breakout plan | `YYYY-MM-DD-topic.md` | Add-only (kept out of `plan/` so single-track breakouts do not shadow the newest whole-project milestone plan). |

## How to find what is current

| You want | Do this |
| --- | --- |
| Where the project stands | `README.md` (status and milestones), then the newest file in `plan/`. |
| What to work on | `pnpm tasks`, the open issues labelled `task` or `found`, and the coordination issue #114. |
| Who holds what | `pnpm tasks --claims`, or the issue's assignee and its `Claimed by` comment. |
| Open questions for Paul | `grep -l "Status: open" docs/questions/*.md` |
| Decisions still waiting for Paul | `grep -li "status: proposed" docs/decisions/*.md` |
| Accepted decisions on a topic | `grep -li "status: accepted" docs/decisions/*.md`, then search for the topic. |
| Older open decisions (D1 to D11 and sections 20 to 32) | `design/06-open-decisions.md` |
| Everything about one task | `docs/tasks/<id>.md`, then `ls docs/log/*<id>*` and `docs/log/gpu/`. |
| Every feature flag | The "All feature flags" table at the end of the top-level `README.md` (generated; name, default, what it does). Source: `apps/web/src/flags/`, render passes that export `flag`, and `SKELETON_DEFAULT_FLAGS` in `apps/web/src/skeleton/wire.ts`. |
| How a package works | `packages/<name>/AGENTS.md`, and its workbench (`pnpm wb <name>`). |

When two documents disagree, trust them in this order: an accepted decision record, then
the design section, then the plan, then a task file, then a log. Fix the one that is wrong,
or open a `found` issue if it is not yours to change (`AGENTS.md`, "Report what you find").

## Adding a design section

Section numbers are picked by hand, so two agents can pick the same one. Before you add
`design/NN-topic.md`, check open pull requests for new files in `docs/design/` and take a
number nobody uses. Number 36 is taken by the O'Neill cylinder design (pull request 2219,
still open). Add your line to `design/README.md` in the same pull request; on a conflict
there, keep both lines.
