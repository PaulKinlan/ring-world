# Automate worker bridge discovery, barrel export generation, and SwiftShader test guards

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (answering `docs/questions/2026-12-09-dev-flow-speedups.md`)

## Decision
Adopt **Option A (`#1494`, `#1495`, `#1496`)**: move `apps/web/src/workers/render.ts` to `import.meta.glob` bridge auto-discovery, adopt deterministic barrel export generation/checking (`pnpm gen:exports`), and centralize SwiftShader downscaling guards in `@arcward/render` test utilities.
