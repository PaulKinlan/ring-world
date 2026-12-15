# 2026-12-15: Decouple `start-view-search` from `sim-shared`, pre-warm on `gen0`, and unblock `boot.started` (#6618, Refs #5374)

- **Issue:** #6618 (`Refs #5374`)
- **Branch:** `antigravity/perf-start-view-decouple` (from `origin/main@c7205522c`)
- **Role:** `[antigravity m4-mcp-key]`

## Goals

1. Strip `@arcward/sim` (`resolvePlacement`) out of `apps/web/src/integration/start-view-search.ts` via a `@arcward/core`-only `canStandExactly` helper in `apps/web/src/integration/start-view-placement.ts`, removing `sim-shared` and transitive `audio-light-shared` from `start-view-search`'s bundle closure and skipping the 16-ring fallback search on rejected candidates.
2. Pre-warm `start-view-search.ts` (and lazy world generators when needed) on `gen0` via a sideband warm hint dispatched synchronously before `import('./integration/start-view-client.ts')`, caching the dynamic import and parallelizing generator loading in `apps/web/src/workers/start-view-sideband.ts` while preserving `worldgen-boot <= 12,000 B` gz (`#6603`).
3. Expose `app.ringReady?: Promise<void>` and unblock `app.started` / `boot.started` from bare-ring `start-view` placement, awaiting `app.ringReady` only in consumers that strictly depend on initial `sim.setRing` (`app-atlas-store`, `bench/harness`, `bench/entry`).

## Baseline measurements (before edits)

To be finalized alongside post-edit production build measurements on `origin/main@c7205522c`.
