# Work Log: Flag-Gated Sim Worker Sidekick & Ref-Resolver Wiring (`#5761`, `#5762`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Issues:** `#5761` (`sim: sidekick worker registration and trusted owner binding have no wiring owner`), `#5762` (`sim: register resolveRefs in the flag-gated worker channel alongside sidekick entity`)
- **Branch:** `antigravity/feat-5761-5762-sim-sidekick-worker-wiring`

## Plan

1. Register `packages/sim/src/sidekick/system.ts` + `sidekick: { flag: 'sidekick' }` in `LAZY_SYSTEM_METADATA` (strictly opt-in, zero bare `/` bundle impact).
2. Extract sideband message guards into `packages/sim/src/core/worker-sideband.ts` (keeping `packages/sim/src/worker.ts` cleanly below its `1198` frozen LOC cap) and add trusted private-session (`__arcwardSidekickSession`) and place-memory (`__arcwardSidekickPlace`) sideband messages.
3. Add lazy `packages/sim/src/sidekick-worker.ts` (dynamically imported ONLY when `world.flags.has('sidekick')`) coordinating `bindSidekick`, `handleSidekick`, and one `createRefResolver(trustedAddress)` per trusted local sidekick with ring-scoped place memory and revocation on `ownerId: null` / `stop()`.
4. Wire `sidekickSpawn`, `sidekickTask`, `sidekickRecall`, and `resolveRefs` in `packages/sim/src/worker.ts` (`IN_TYPES` + flag-gated channel handlers).
5. Add comprehensive worker tests in `packages/sim/src/sidekick/worker-wiring.test.ts` and verify with `pnpm check --strict --browser=none`.

## Status

- In progress.
