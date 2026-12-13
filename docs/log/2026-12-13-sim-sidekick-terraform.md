# Log: sim-sidekick-terraform (`#4876`, Wave 20)

- **Date:** 2026-12-13
- **Contributor:** `[antigravity gemini-4-hydrogen]`
- **Issue:** `#4876` (`Closes #4876`)
- **Files owned & touched:**
  - `packages/sim/src/sidekick-terraform/types.ts`
  - `packages/sim/src/sidekick-terraform/undo.ts`
  - `packages/sim/src/sidekick-terraform/guards.ts`
  - `packages/sim/src/sidekick-terraform/behaviours.ts`
  - `packages/sim/src/sidekick-terraform/session.ts`
  - `packages/sim/src/sidekick-terraform/sidekick-terraform.test.ts`
  - `docs/log/2026-12-13-sim-sidekick-terraform.md`

## What Was Built

1. **Identity, Ownership & Digging Undo Integration (`types.ts`, `undo.ts`):**
   - Strictly formats and verifies sidekick brush author attribution as `agent:sidekick:<ownerId>:<n>` (`authorKind: 'agent'`) with per-op `taskId` and `opId` metadata, rejecting empty, oversize, control-character, prototype-key (`__proto__`, `constructor`, `prototype`), and non-numeric drone suffix inputs.
   - Bridges `#4868` `SidekickState` via `dronePoseFromSidekickState` (`mode === 'walk'`).
   - Dropped temporary local undo mirror after `#5774` (`PR #5805`) merged on `main`: `undoWorldSidekickTask` authenticates `sessionOwnerId === cmd.ownerId` and `cmd.sidekick`, then calls `rollbackWorldDigByTask` (`packages/sim/src/digging/system.ts` + `DigEditLog`, `DEFAULT_MAX_EDIT_HISTORY = 512`) so interleaved human edits and other tasks from the same drone are preserved, zeroed chunks prune back to `0` bytes, and repeat undo is idempotent.
2. **Spatial Guards, Behaviour State Machine & Session Binding (`guards.ts`, `behaviours.ts`, `session.ts`):**
   - Delegates `World` brush ops directly through `applyDigOp` with `reachOrigin: drone.pos` (`drone.grounded === true && ringDistanceM <= 16 m`), independent of player `world.view.pos`.
   - Protects `spawnAnchor` (`35 m`), notable features (`FeatureSource` / worldgen `featuresNear` within `35 m`), Option B cylindrical glass window strips (`isDigPosOnOptionBWindow`), and foundation bedrock (`hitFoundation`).
   - Implements cadence-throttled (`SIDEKICK_CADENCE_TICKS = 4`) strokes for `terraform` (`dig`, `fill`, `flatten`, `smooth`) and `dig_down` shafts with circumferential `ts0 = 0` seam wrap, `flatten` convergence, and zero-progress stall termination (`stuck / unreachable`).

## Verification & Measurements

- **Node tests (`@arcward/sim`):** `pnpm --filter @arcward/sim exec vitest run --project node src/sidekick-terraform/sidekick-terraform.test.ts` — `7 passed` (`7/7`).
- **Budget (`@arcward/perfkit` `measureBudget`, 40-tick active `radiusM = 3.0` terraform cycle, 4 rounds / 1 warmup):**
  - `cycle = 0.521 ms`, amortized `0.0130 ms / sidekick / tick` (`runnerFactor = 1.00`), well within the `< 0.2 ms / sidekick / tick` budget (`Rule-9` 10x CI cap `2.0 ms / tick`).
- **Workspace check:** recorded on PR `#5790` on the latest commit (`--browser=none`).
