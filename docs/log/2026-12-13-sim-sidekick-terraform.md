# Log: sim-sidekick-terraform (`#4876`, Wave 20)

- **Date:** 2026-12-13
- **Contributor:** `[antigravity gemini-4-hydrogen]`
- **Issue:** `#4876` (`Refs #4876` staged Draft PR)
- **Files owned & touched:**
  - `packages/sim/src/sidekick-terraform/types.ts`
  - `packages/sim/src/sidekick-terraform/undo.ts`
  - `packages/sim/src/sidekick-terraform/guards.ts`
  - `packages/sim/src/sidekick-terraform/behaviours.ts`
  - `packages/sim/src/sidekick-terraform/session.ts`
  - `packages/sim/src/sidekick-terraform/sidekick-terraform.test.ts`
  - `docs/log/2026-12-13-sim-sidekick-terraform.md`

## What Was Built

1. **Identity, Ownership & Task-Scoped Undo (`types.ts`, `undo.ts`):**
   - Strictly formats and verifies sidekick brush author attribution as `agent:sidekick:<ownerId>:<n>` (`authorKind: 'agent'`) with per-op `taskId` and `opId` metadata, rejecting empty, oversize, control-character, prototype-key (`__proto__`, `constructor`, `prototype`), and non-numeric drone suffix inputs.
   - Implements `TaskScopedVolumeLog` (`maxEntries = 4_096`, above the `128`-op digging log ceiling) so `sidekickUndo` verifies `sessionOwnerId === cmd.ownerId`, scopes rollback strictly to `(author, taskId)`, preserves interleaved human edits and other tasks from the same drone on overlapping chunks, prunes newly created chunks back to `0` bytes, handles repeat/idempotent undo and interrupted partial tasks, and matches clean deterministic replay byte-for-byte across packed chunk buffers.
2. **Spatial Guards, Behaviour State Machine & Session Binding (`guards.ts`, `behaviours.ts`, `session.ts`):**
   - Enforces reach from `drone.pos` (`drone.grounded === true` and `ringDistanceM <= 16 m`), independent of player `world.view.pos`.
   - Protects `spawnAnchor` (`35 m`), notable landmarks (`FeatureSource` / worldgen `featuresNear` within `35 m`), Option B cylindrical glass window strips (`isDigPosOnOptionBWindow`), and foundation bedrock (`hitFoundation`).
   - Implements deterministic cadence-throttled (`SIDEKICK_CADENCE_TICKS = 4`) strokes for `terraform` (`dig`, `fill`, `flatten`, `smooth`) and `dig_down` shafts with circumferential `ts0 = 0` seam wrap, `flatten` height convergence, and zero-progress stall termination (`stuck / unreachable`).
   - Filed unassigned `#5774` (`found`, `size-S`) documenting the two `packages/sim/src/digging/` upstream gaps (`DigEditEntry.taskId` / task-scoped rollback and `applyDigOp` caller-origin reach) rather than editing outside `#4876` ownership.

## Verification & Measurements

- **Node tests (`@arcward/sim`):** `pnpm --filter @arcward/sim exec vitest run --project node src/sidekick-terraform/sidekick-terraform.test.ts` — `7 passed` (`7/7`).
- **Budget (`@arcward/perfkit` `measureBudget`, 40-tick active `radiusM = 3.0` terraform cycle, 4 rounds / 1 warmup):**
  - `cycle = 0.486 ms`, amortized `0.0122 ms / sidekick / tick` (`runnerFactor = 1.31`), well within the `< 0.2 ms / sidekick / tick` budget (`Rule-9` 10x CI cap `2.0 ms / tick`).
- **Workspace check:** recorded in Draft PR check receipt comment on the head commit (`--browser=none`).
