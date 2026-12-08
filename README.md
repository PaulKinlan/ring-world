# Arcward

*Arcward: the direction toward the arch. Working title until 2026-12-07 was "Ring World"; the repository is still named `ring-world`.*

A walkable, procedurally generated ringworld in the browser, built on WebGPU.
Every ring is unique, and rings live in a shared universe. The first goal is to make
the scale and grandeur of a ring feel real when you stand on it. Survival gameplay,
multiplayer (people joining the same worlds) and travel between rings come later, and
the architecture leaves room for them from the start.

**Status:** building milestone M1, "Stand on the ring". Work is split into tasks that agents pick up as GitHub issues; see `AGENTS.md`.

## Where things live

| Path | What it holds |
| --- | --- |
| `docs/design/` | The design doc, split by topic. Start at `docs/design/README.md`. |
| `docs/questions/` | One file per open question for Paul, with options and a recommendation. |
| `docs/decisions/` | One short record per decision, with its status (proposed, accepted, superseded). |
| `docs/plan/` | Implementation plans: packages, contracts, tooling, milestones. |
| `docs/tasks/` | One file per implementation task, for agents to pick up in parallel. |
| `docs/log/` | Dated work log. One file per day, newest facts at the bottom. |
| `assets/` | Concept art, palettes, and later 3D models, each with its source and prompt or script. |
| `demos/` | Small self-contained prototypes. Each has its own README saying what it proves. |
| `AGENTS.md` | Working rules for any person or AI tool that contributes. |

## Roadmap

1. **Design foundation** (this step): repo, design doc, open decisions.
2. **Visual direction:** concept art, mood boards, biome and theme palettes, 3D asset plan.
3. **Scale prototype:** stand on the ring, see it arc into the sky, watch the star and shadow cycle.
4. **Review and roadmap:** lock key decisions, plan the build phases.
