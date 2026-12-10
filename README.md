# Arcward

*Arcward: the direction toward the arch. Working title until 2026-12-07 was "Ring World"; the repository is still named `ring-world`.*

A walkable, procedurally generated ringworld in the browser, built on WebGPU.
Every ring is unique, and rings live in a shared universe. The first goal is to make
the scale and grandeur of a ring feel real when you stand on it. Survival gameplay,
multiplayer (people joining the same worlds) and travel between rings come later, and
the architecture leaves room for them from the start.

[![Live WebGPU view in Arcward: sunlit hillside of magenta, violet, and gold forest overlooking a cobalt lake, volumetric clouds, and the towering Ringworld arch curving up across the sky](docs/images/arcward-hero.jpg)](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38)

*Live WebGPU screenshot captured in Chrome (`1600×900`, default settings) overlooking a lake valley on ring `delvor-furraszen` with the ringworld arch rising overhead — [open this view in Arcward](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38).*

**Status (2026-12-10):** M1 "Stand on the ring", M1.5 "It looks right", M1.6 "Something
to find" and the mobile first slice are done and live at <https://arcward.app>. M2 (digging,
craft, sound, 3D models) is closing. Next is M3 "The Living Ring", then M4 "Shared Worlds"
(decision `docs/decisions/2026-12-09-m3-living-ring-before-m4.md`). Later-milestone features
already exist behind `?flags=`, off by default. Work is split into tasks that agents pick up
as GitHub issues; see `AGENTS.md`.

## Start here

- **To try the game:** open <https://arcward.app>. Every feature that is not on by default
  is behind a flag: add `?flags=flag-hub` to any ring link and press `Shift+F` to switch flags
  live. Curated links are in `demos/m2-m6-showcase/README.md`.
- **To contribute (person or AI tool):** read `AGENTS.md`, then `docs/README.md` (how the
  docs are organised and how to find what is current). The coordination issue (#114) says
  what is claimed and what is free.
- **To understand the design:** `docs/design/README.md`, then the section you need.
- **To see what is planned:** `docs/plan/` (M1 plan and the M2 to M6 plan). Milestone order
  and scope changes are in `docs/decisions/`.

## Where things live

| Path | What it holds |
| --- | --- |
| `AGENTS.md` | Working rules for any person or AI tool that contributes: claiming, pull requests, merging. |
| `apps/web/` | The game page (boot, workers, flags in `apps/web/src/flags/`). |
| `apps/collector/` | The Cloudflare Worker: serves the page, takes telemetry, the admin API. |
| `packages/` | The engine, one package per concern (`core` contracts, `render`, `sim`, `worldgen`, ...). Each has its own `AGENTS.md`. |
| `tools/` | Repo tooling: checks, bench, logs, trace, models, MCP explorer. |
| `docs/design/` | The design doc, split by topic. Start at `docs/design/README.md`. |
| `docs/plan/` | Implementation plans: packages, contracts, milestones, waves. |
| `docs/tasks/` | One file per implementation task (the spec); each has a GitHub issue (the claim). |
| `docs/questions/` | One file per question for Paul, with options and a recommendation. |
| `docs/decisions/` | One short record per decision, with its status (proposed, accepted, superseded). |
| `docs/log/` | Work log: one file per session, `YYYY-MM-DD-topic.md`. GPU results in `docs/log/gpu/`. |
| `docs/ops/` | How the running system works: Cloudflare deploys, the admin API, the MCP server, the flag skeleton. |
| `docs/shaders/` | Notes on the WGSL shaders and their conventions. |
| `docs/reviews/` | Independent reviews of the project and how it is run. |
| `assets/` | Concept art, palettes and models, each with its source and prompt or script. |
| `demos/` | Small self-contained prototypes. Each has its own README saying what it proves. |

## Commands

```sh
pnpm install          # pnpm only; dependencies must be at least 24 days old (AGENTS.md rule 10)
pnpm dev              # the game at http://localhost:5173/, collector Worker in front
pnpm wb [pkg]         # package workbenches at /wb/<pkg>/
pnpm check            # what CI runs: repo checks + affected typecheck, lint, tests
pnpm tasks            # the task board from docs/tasks/ (--claims shows who holds what)
pnpm bench            # benchmarks (--gpu-check on a real GPU)
pnpm logs             # local telemetry (--remote for production, see docs/ops/admin.md)
```

## Feature flags

- Each flag is one file, `apps/web/src/flags/<name>.ts`; list that folder to see them all
  (render passes and sim features can also read a flag name directly). `docs/ops/skeleton.md`
  explains how they work.
- Flags on by default are in `SKELETON_DEFAULT_FLAGS` (`apps/web/src/skeleton/wire.ts`).
  `?flags=no-<flag>` turns one of them off.
- Anything else is off until you ask for it: `?flags=a,b,c`.

## Milestones

| Milestone | State | Plan |
| --- | --- | --- |
| M1 "Stand on the ring" | Done (closed with known perf issues) | `docs/plan/2026-12-08-implementation-plan.md` |
| M1.5 "It looks right", M1.6 "Something to find", mobile first slice | Done, on by default | same, and `docs/design/33-visual-target.md` |
| M2 digging, craft, sound, 3D models | Closing | `docs/plan/2026-12-09-future-milestones.md` section 2 |
| M3 "The Living Ring" | Next | same, section 3 |
| M4 "Shared Worlds" | After M3 | same, section 4 |
| M5 survival, M6 beyond the ring | Later; flag-only work | same, sections 5 and 6 |
