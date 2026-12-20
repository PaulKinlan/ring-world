# 09. Structure for many agents working at once

Requirement from Paul (decision `2026-12-07-parallel-agent-structure`): many agents
work on the project at the same time, without merge problems and without long build
or CI times. Iteration is rapid.

## Where conflicts and slowness come from

1. Two changes edit the same file.
2. One change alters something many others depend on.
3. Every change rebuilds and retests everything.

The structure below removes each cause.

## 1. No shared hot files

- **One thing per file.** One biome, one province theme, one system, one shader, one
  decision, one log entry, one benchmark scene: each is its own file.
- **Discovery, not registries.** Content and systems are found by folder scan at build
  time. Adding a biome means adding a file. No central list is edited by hand.
- **No hand-maintained indexes.** Tables of contents and lists of decisions are
  generated or left out.
- **Logs and decisions are add-only.** Log files are named by date and topic
  (`docs/log/2026-12-14-fix-6278-terrain-lod-popin.md`). Decision files are named by date and topic,
  not by a running number, because two agents would pick the same next number.
- **Formatting is automatic** and enforced, so there are no style-only differences.
- **Generated files are never committed.**
- **Dependencies change rarely**, in their own small pull request, because the lock
  file is the one unavoidable shared file.

## 2. Small packages with fixed contracts

- The modules in 05 are separate packages. Each has one public entry file; nothing
  reaches into another package's internals. This is checked automatically.
- Shared types and interfaces ("contracts") live in `core`. A contract change is made
  alone, first, in a small pull request. Work that depends on it starts after it merges.
- Large packages are divided by feature folder (`render/sky`, `render/terrain`,
  `worldgen/climate`), and a task is scoped to one folder.
- Each package has its own `AGENTS.md`: what it is for, its contract, how to test it
  in under 30 seconds, and what not to touch.
- Each package has a **workbench**: a small page or script that runs that package
  alone with fake inputs. An agent can build and verify the sky without the terrain existing.

## 3. Unfinished work merges safely

- Development is on short branches, merged within hours, not days.
- Incomplete features merge behind a flag, off by default, switchable from the URL
  (`?flags=new-clouds`). Nothing waits on a long-lived branch.
- Pull requests are small and single-purpose. Checks pass, then it merges automatically.
- Every pull request gets a Cloudflare preview deployment with observability on (08),
  so it can be tried from a link.

## 4. Only run what changed

- The build system knows the package graph. A change runs type checks, lint and tests
  only for the packages it affects, with results cached and shared between machines.
- Development uses native modules with no bundling step, so start-up and reload are near instant.
- Tests sit next to the code they test and are fast by rule. World generation golden
  tests are hash comparisons.
- **Target: required checks on a typical pull request finish in under 2 minutes.**
- Slow checks do not block merging. Full benchmarks, screenshot comparisons and
  end-to-end runs happen after merge on `main` and nightly, and open an issue when they fail.

Proposed tooling, to confirm when code starts: pnpm workspaces, Turborepo (or
equivalent) for affected-only tasks and remote cache, Vite, Vitest, TypeScript project
references, Biome for format and lint, GitHub merge queue.

## 5. Coordinating the agents

- Work is described as GitHub issues, each scoped to one package or feature folder and
  small enough for one pull request.
- An agent claims an issue by assigning it before starting, and does not start work
  that overlaps an open claim.
- Contract changes and dependency changes are labelled and done one at a time.
- An agent reads the package's `AGENTS.md` and the relevant design section, does the
  task, adds a log entry, and opens the pull request.
- Local observability logs (`.logs/`, see 08) let an agent check its own work in a
  real browser run.

## What this costs

More packages and more rules at the start, and some duplication in workbenches. It
needs the contracts in `core` to be designed with care early, because they are the one
place where parallel work has to queue.
