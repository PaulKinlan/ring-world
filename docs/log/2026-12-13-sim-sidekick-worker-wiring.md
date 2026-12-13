# Work Log: Flag-Gated Sim Worker Sidekick & Ref-Resolver Wiring (`#5761`, `#5762`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Issues:** `#5761` (`sim: sidekick worker registration and trusted owner binding have no wiring owner`), `#5762` (`sim: register resolveRefs in the flag-gated worker channel alongside sidekick entity`)
- **Branch:** `antigravity/feat-5761-5762-sim-sidekick-worker-wiring`

## Summary of Changes

- **`packages/sim/src/sidekick/system.ts` & `packages/sim/src/core/systems-lazy.ts`:**
  - Added `packages/sim/src/sidekick/system.ts` re-exporting `system` (order `130`) from `./entity.ts`.
  - Registered `sidekick: { flag: 'sidekick' }` in `LAZY_SYSTEM_METADATA` (strictly opt-in, NOT in `CORE_SYSTEM_IDS` or `DEFAULT_BOOT_LAZY_SYSTEM_IDS`, preserving `systems-lazy.test.ts` partition parity and `+0 B` bare `/` impact).
- **`packages/sim/src/core/worker-sideband.ts` & `packages/sim/src/core/public.ts`:**
  - Extracted worker sideband message types/validators and `createChannelPortSkippingSideband` out of `worker.ts` (shrinking `worker.ts` from `1198` to `1186` LOC, below its `1198` frozen cap).
  - Added validated private sideband messages `SidekickSessionSimMessage` (`__arcwardSidekickSession`, supporting `ownerId: string | null` + optional `sidekick`) and `SidekickPlaceSimMessage` (`__arcwardSidekickPlace`, `name` / `forget` / `list` scoped to `ringKey(world.ring)`).
- **`packages/sim/src/sidekick-worker.ts`** (`131` LOC, dynamically imported ONLY when `world.flags.has('sidekick')`):
  - Coordinates `bindSidekick`, `handleSidekick`, and one `createRefResolver(trustedAddress)` per trusted local sidekick.
  - Never accepts identity from `sidekickSpawn`, `sidekickTask`, `sidekickRecall`, or `resolveRefs`; enforces exact `{ ownerId, sidekick }` match against the bound trusted private session.
  - Connects `bindSidekick`'s `resolve` callback to `createRefResolver` so `go_to` tasks resolve `@target`, `@place:<name>`, and `feature:*`.
  - Rebinds cleanly on `setRing`, revokes immediately via `bindSidekick(world, null)` on `ownerId: null` or `stop()`, and creates a fresh resolver on owner switch so places never leak across sessions.
- **`packages/sim/src/worker.ts`:**
  - Added `'sidekickSpawn'`, `'sidekickTask'`, `'sidekickRecall'`, and `'resolveRefs'` to `IN_TYPES` and wired flag-gated channel handlers + lazy `import('./sidekick-worker.ts')` + `setRing` rebinding + `stop()` disposal.
  - Added optional `sidekickSession` to `SimWorkerOptions` for direct test/host injection.
- **`packages/sim/src/sidekick/worker-wiring.test.ts` & `packages/sim/src/core/systems-lazy.test.ts`:**
  - Verified disabled mode (`0` lazy loads, `0` replies), untrusted spawn/resolveRefs rejection, wrong-owner & wrong-sidekick spoofing rejection, full spawn/task (`wait`, `go_to @place:Camp` arrival)/recall lifecycle, overlapping `resolveRefs` request ids, `> 6` ref rejection, ring-scoped place memory (`name`/`list`/`forget` + cross-ring isolation), `null` revocation, and cross-owner place isolation.

## Verification

- Part-1 off-GPU strict check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) run on latest commit before requesting Part-1 audit.
