# Private blueprint library (#7199)

Fleet implementer. Staging owner-scoped collector handlers behind the sidekick build flags while the additive contract (#7210) lands. Worker dispatch, migration and bucket wiring need #7235 outside this task's ownership.

- Wrote failing handler tests first, then implemented GET collection and GET/PUT/DELETE item routes. Both `sidekick` and `sidekick-build` must be present. A pre-existing signed player cookie is required; the current design 40 §6 identity is anonymous, not cross-device sign-in. No account linker exists in this scope.
- Private R2 versions, D1 owner/id keys and an atomic quota check allow 100 live files per owner, each at most 64 KiB, 32 tags of 64 code units. Unpublished or superseded objects are deleted; outages across both stores can still leave inaccessible orphans. No file key or identity in list output. Both IP and identity write limits apply.
- Collector typecheck and six handler tests passed (48 ms, Vitest, SQLite and in-memory bucket), including a last-slot race, forged and foreign identities, failed upload, rollback and lost acknowledgement. No rendering change.
- Before ready: #7187 is blocked on #7208. Replace contract-mirror.ts with public core imports when available. #7235 needs Worker routing, rate coverage, migration and private bucket provisioning before deployment and preview verification.

2026-12-21: #7187 landed in #7347. Deleted `blueprints/contract-mirror.ts`; `validate.ts`
imports the blueprint limits, types and `isBlueprint` from `@arcward/core`. Its height table
now covers core's full 20-kind catalogue (copied from `sim/building/catalog.ts`; collector
cannot import sim) and accepts material slots 0-2 like the sim, instead of slot 0 only. The
bad-material test case moved from `mat: 1` to `mat: 3`.
