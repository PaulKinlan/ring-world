# Tasks

One file per task. A task is one agent, one package or folder, one pull request (or a
short series of small ones). The plan behind them is
`docs/plan/2026-12-08-implementation-plan.md`; read it first.

This folder has no index on purpose (09): `pnpm tasks` prints the board from the
files' front matter once the scaffold exists. Until then, `grep -l "wave: 1" docs/tasks/*.md`.

## File name

`<task-id>.md`, where the id is a short kebab-case name (`worldgen-terrain`), never a
number, so two people adding tasks at once cannot collide.

## Front matter

```yaml
---
id: worldgen-terrain              # same as the file name
title: "Terrain height function and tiles"
milestone: M1
wave: 3                           # earliest wave it can start in
package: packages/worldgen        # the package or app it works in
owns:                             # files and folders only this task changes
  - packages/worldgen/src/terrain/**
depends_on: [core-contracts, rng, noise, ringspec]   # task ids that must have merged
critical_path: true
size: M                           # S under a day, M one to two days, L more (split L if you can)
design: [03-procedural-generation.md, 04-rendering.md]   # sections in docs/design to read
---
```

There is no `status` field: a task's state lives where it can change without a merge
conflict (an issue, or its pull request), not in this file.

## Body sections, in this order

1. **Goal**: one paragraph.
2. **Consumes**: contracts and functions from other tasks, by exact name.
3. **Produces**: what later tasks rely on, by exact name and signature.
4. **Steps**: the order to build it in, tests first where they are named.
5. **Definition of done**: checkable items, including tests, benchmarks and budgets.
6. **Out of scope**: what not to do here, and which task does it.

## Two rules every task's definition of done includes

- **Switched on in the skeleton.** Once `walking-skeleton` has merged, a task is done
  only when its work runs in the deployed page behind a flag (`?flags=<name>`). The
  flag is one file, `apps/web/src/flags/<task-id>.ts`, which every task owns for its
  own id without listing it under `owns` and has been checked on its preview URL.
  Pure libraries with no visible effect (for example `noise`) say so in their log
  instead.
- **Real GPU items are separate.** Render tasks have a "Needs a real GPU" section;
  see `bench-harness`.

## Adding or changing a task

Add a new file. Change an existing task only before it is claimed; after that, add a
follow-up task instead. A task that needs a contract change names a `contract-*` task
as its dependency.
