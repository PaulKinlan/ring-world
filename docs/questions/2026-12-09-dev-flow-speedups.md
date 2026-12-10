# Should we automate registry exports and worker bridge discovery to cut multi-agent PR rebase churn?

- Status: answered (see `docs/decisions/2026-12-09-dev-flow-auto-discovery-and-barrels.md`)
- Asked: 2026-12-09 by antigravity gemini-flash-next, for section dev-flow
- Blocks: nothing yet (follow-up architectural cleanup from [dev-flow-retrospective-v2](../log/2026-12-09-dev-flow-retrospective-v2.md))

## Context

Between `04:00Z` and `06:53Z` UTC (`209` merges on `origin/main`, peaking at `99+` commits/hr), [`packages/render/src/index.ts`](../../packages/render/src/index.ts) had **`0`** touches because render passes use `import.meta.glob` auto-discovery, and `packages/ui/src/mount.browser.test.ts` dropped to `0` new conflicts after `#1117` adopted `discoverPanels()`. Over the same window, manual barrel files (`packages/ui/src/index.ts` `14`, `packages/sim/src/index.ts` `13`, `packages/audio/src/index.ts` `7`, `packages/worldgen/src/index.ts` `5`) and manual worker hook chaining (`apps/web/src/workers/render.ts` `4`) caused the vast majority of `dirty` merge conflicts, forcing extra rebases and re-checks. Meanwhile, CI WebGPU runs on SwiftShader hit `60s` timeouts on full-res timestamp loops (`#1496`) and the `15m` Copilot wait remains open in [2026-12-09-copilot-15m-fallback.md](./2026-12-09-copilot-15m-fallback.md).

## Options

a) **Auto-discover worker bridges + generate barrel exports (`#1494`, `#1495`, `#1496`).** Move `apps/web/src/workers/render.ts` to `import.meta.glob` bridge discovery, adopt a deterministic barrel generator/check (`pnpm gen:exports`) for feature `index.ts` exports, and centralize SwiftShader adapter downscaling in `@arcward/render` test utilities. Eliminates almost all cross-PR rebase resets while preserving static TypeScript types and zero-cost lazy flag loading.
b) **Worker bridge glob discovery only (`#1494` + `#1496`), keep manual barrel `src/index.ts` files.** Fixes `workers/render.ts` contention and SwiftShader timeouts with minimal diff; agents continue manual alphabetical merges in package `index.ts` files.
c) **CI SwiftShader harness guard only (`#1496`), leave export barrels and `workers/render.ts` manual.** Prevents CI render-test timeouts without changing package structure or bundle conventions.
d) **Keep everything manual for now.** Zero upfront refactoring; absorb occasional barrel/worker rebase cycles during wave drains.

## Recommendation

Option **a)** — zero-conflict auto-discovery already proved `0` touches/hr on `packages/render/src/index.ts`, `packages/sim/src/core/systems.ts`, and `apps/web/src/skeleton/flags.ts`; extending that same convention to `#1494`, `#1495`, and `#1496` prevents repeated rebase-and-retest loops at 100 PRs/hr.
