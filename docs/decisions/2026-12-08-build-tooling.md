# Build tooling and repository layout for implementation

- Status: proposed
- Date: 2026-12-08
- Decided by: (Paul to decide)

## Context
Implementation is about to start with many agents in parallel (09). The plan in
`docs/plan/2026-12-08-implementation-plan.md` needs a fixed tool set and layout so that
the first task can create it once and no later task edits root files.

## Decision
TypeScript in a pnpm workspace (`apps/`, `packages/`, `tools/`), Turborepo for
affected-only checks, Biome for format and lint, Vitest (Node and Chromium browser mode),
Vite with the Cloudflare Vite plugin for local development, Wrangler for deploys,
Playwright for browser runs and benchmarks, GitHub Actions for CI. Packages declare
their layer in their own `package.json`; a checker enforces downward-only imports and
bans non-deterministic maths in generation packages.

## Consequences
The `repo-scaffold` task installs all of it in one PR. Changing a tool later is its own
PR. Turborepo's remote cache is not set up until CI time needs it.
