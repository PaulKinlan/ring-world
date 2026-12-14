# 2026-12-14 — `contract-survival-dropped-pack` (`#5965`)

- **Kind:** Additive `packages/core` contract change (`Refs #5965`, `docs/tasks/sim-survival-death.md`)
- **Branch:** `antigravity/contract-survival-dropped-pack`

## What changed

1. Added optional `droppedPack?: { pos: RingPos }` to `SimToMain` `'view'` messages in `packages/core/src/messages.ts` so `sim` can publish the player's active dropped-pack marker to the main thread for compass/map rendering without allocating a separate message channel.
2. Added a type & `isMessage` check in `packages/core/src/messages.test.ts`.
