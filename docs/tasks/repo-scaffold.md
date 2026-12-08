---
id: repo-scaffold
title: "Workspace, tooling, package stubs, checks and CI"
milestone: M1
wave: 0
package: (root)
owns:
  - package.json
  - pnpm-workspace.yaml
  - pnpm-lock.yaml
  - turbo.json
  - biome.json
  - tsconfig.base.json
  - .github/workflows/**
  - .nvmrc
  - .gitignore
  - tools/check/**
  - tools/new-package/**
  - packages/*/package.json
  - packages/*/AGENTS.md
  - packages/*/tsconfig.json
  - apps/*/package.json
depends_on: []
critical_path: true
size: M
design: [05-architecture.md, 09-parallel-development.md, 08-performance-and-observability.md]
---

## Goal

Create the workspace so that every later task only adds files inside its own package.
After this merges, nobody should need to edit a root file or the lock file except in a
dependency PR.

## Consumes

Nothing. Read the plan sections 2, 3, 11 and 14.

## Produces

- pnpm workspace with `packages/*`, `apps/*`, `tools/*`. Node version pinned in `.nvmrc`
  (current LTS). Exact versions for every dependency.
- **A stub for every package and app in plan section 2**: `package.json` named
  `@arcward/<folder>` with `"exports": { ".": "./src/index.ts" }`, `"type": "module"`,
  `"arcward": { "layer": N }` from the plan's layer table, its dependencies already
  listed, `tsconfig.json` with project references, an empty `src/index.ts`, a passing
  placeholder test, and an `AGENTS.md` from a template (purpose, contract, how to test
  in under 30 s, budgets, do-not-touch).
- All third-party dependencies M1 needs, installed once: `typescript`, `@webgpu/types`,
  `vite`, `@cloudflare/vite-plugin`, `wrangler`, `@cloudflare/workers-types`,
  `vitest`, `@vitest/browser`, `playwright`, `@biomejs/biome`, `turbo`.
- Root scripts from plan section 11: `dev`, `check`, `test`, `wb`, `bench`, `logs`,
  `new:package`, `golden:update`, `tasks`. Scripts whose tool belongs to a later task
  call that package's script, so the later task fills it in without editing the root.
- `tools/check`: (a) layer checker reading each `package.json`; (b) a check that imports
  of `@arcward/*` resolve only to entry files (the `exports` field does most of this; add
  a Biome `noRestrictedImports` rule for deep paths); (c) a check that the determinism
  packages (`rng`, `noise`, `ringspec`, `light`, `worldgen`) do not use `Math.sin`, `cos`,
  `tan`, `exp`, `log`, `pow`, `atan2`, `asin`, `acos`, `sinh`, `cosh`, `tanh`, `hypot`,
  `cbrt`, `random`, `Date.now`; (d) a task-file linter for `docs/tasks/*.md` front matter
  (fields from `docs/tasks/README.md`, ids match file names, `depends_on` ids exist,
  no cycles). `pnpm tasks` prints waves and which tasks are unblocked.
- `turbo.json` with `typecheck`, `lint`, `test`, `build` and an aggregate `check`, with
  inputs per package so `turbo run check --affected` only runs changed packages and
  their dependants.
- `.github/workflows/pr.yml`: install (cached store), `pnpm check` affected, tools/check,
  target under 2 minutes. `main.yml` and `nightly.yml` as empty shells that later tasks
  (`deploy-pipeline`, `bench-harness`) fill in, each in its own file.
- `tools/new-package`: `pnpm new:package <name> --layer N` creates a stub like the above.

## Steps

1. Workspace, TypeScript base config (strict, `noUncheckedIndexedAccess`, ES2023, `lib`
   with `DOM`, `WebWorker`; per-package overrides where a package must not see the DOM).
2. Biome config. Vitest workspace config (node by default, browser projects opt in).
3. Package stubs and AGENTS template, then the checkers with their own tests (a fixture
   package that breaks each rule must fail).
4. Turbo and CI. Open the PR; time the CI run.

## Definition of done

- `pnpm install && pnpm check` passes on a clean clone in under 2 minutes on CI.
- Each checker has a failing fixture test.
- Changing one file in `packages/noise` runs checks only for `noise` and its dependants
  (show the turbo output in the PR).
- `pnpm tasks` lists all task files with their waves.
- Log file `docs/log/YYYY-MM-DD-repo-scaffold.md`.

## Out of scope

Any real package code. The Vite app config (`app-shell`), the collector (`collector`),
deploys (`deploy-pipeline`).
