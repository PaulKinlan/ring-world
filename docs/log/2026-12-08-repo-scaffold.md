# 2026-12-08: repo-scaffold (Claude, Opus 5.5)

Task `repo-scaffold`, issue #10. Paul approved kick-off on 2026-12-08.

## Done

- pnpm workspace (`apps/*`, `packages/*`, `tools/*`) with a stub for every package and app
  in plan section 2: `package.json` with `exports` to `src/index.ts` and its layer, its
  workspace dependencies already declared, `tsconfig.json`, `AGENTS.md`, placeholder test.
- Every M1 third-party dependency installed once at the root, exact versions:
  TypeScript 7.0.2, Vite 8.4.1, Vitest 5.1.2 (plus browser and Playwright provider),
  Playwright 1.65.2, Biome 2.6.10, Turborepo 2.11.14, Wrangler 4.171.1,
  `@cloudflare/vite-plugin`, `@cloudflare/vitest-pool-workers`, `@cloudflare/workers-types`,
  `@webgpu/types`, `@types/node`. pnpm 10.28.0 pinned via `packageManager`; Node 22 in `.nvmrc`.
- `tools/check` (run by `pnpm check` before turbo): package layers, import boundaries
  (entry-only, declared, no relative escapes), determinism bans in `rng`, `noise`,
  `ringspec`, `light`, `worldgen` (Math.sin and friends, `**`, `Math.random`, `Date`),
  and task-file lint. Each has a failing fixture in `tools/check/fixtures/`.
  Biome also blocks deep `@arcward/*/...` imports.
- `pnpm tasks` prints the board; `pnpm tasks --done a,b` marks merged tasks.
- `pnpm new:package <name> --layer N` makes a stub that passes all checks.
- Turborepo: `typecheck`, `lint`, `test`, with a `transit` task so a package's cache key
  changes when a dependency's source changes, without running the dependency's tasks.
- CI: `pr.yml` (affected only, against the PR base), `main.yml` and `nightly.yml` (full).

## Measured

- Full `pnpm check:all` from cold: about 10 s locally (66 tasks).
- Changing one file in `packages/noise` runs checks for `noise`, `worldgen`, `sim` and
  `web` only (turbo `--affected --dry`).

## Changes from the plan

- No TypeScript project references: each package runs `tsc --noEmit`, which reads its
  dependencies' sources through `exports`. This avoids a hand-kept reference list.
- One `lib` (ES2023 + DOM) for all browser packages, because DOM and WebWorker libs
  conflict when packages that run on different threads import each other. Worker entry
  points should type their global scope through a small interface in `core`.
  The collector uses `@cloudflare/workers-types`.
- Biome excludes Markdown, `docs/`, `assets/` and `demos/` (it reformats Markdown and the
  concept sketches otherwise).
- `pnpm dev`, `pnpm wb`, `pnpm logs` and `pnpm bench` print which task builds them.

## Left

- CI time on GitHub is measured on this PR's first run.
- Headless WebGPU in CI is checked by `render-core`.
