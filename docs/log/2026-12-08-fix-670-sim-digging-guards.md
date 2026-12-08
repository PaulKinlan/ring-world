# 2026-12-08 — Fix #670 (`packages/sim/src/digging/**` bounds, raycast, brush, and snapshot guards)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #670 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-670-sim-digging-guards`

## Summary

Hardened `packages/sim/src/digging/**` against unbounded chunk-scan loops, unbounded undo history on non-finite limits, `NaN` miss coordinates from `digRaycastView`, out-of-range uint8 fill materials before `setRing`, and stale cross-ring/disabled snapshot exports:

1. **`packages/sim/src/digging/edit-log.ts`**
   - `captureAffectedBefore`: checks `op.strength` (`> 0` and finite) and `flatten` `targetHM` (finite) upfront to match `store.applyBrush`'s validation; validates `safeGridBounds` (`Number.isSafeInteger` on `span`, `cKey.cu ± span`, `cKey.ch ± span`) and falls back to iterating `store.listEditedChunks()` with wrapped `cs` distance whenever `!safeGridBounds || side^3 > store.editedChunkCount`, eliminating `O(span^3)` freezes on large radii.
   - `DigEditLog` constructor: falls back to `DEFAULT_MAX_EDIT_HISTORY` when `maxHistory` is non-finite (`NaN` / `±Infinity`), preserving bounded undo eviction.
2. **`packages/sim/src/digging/raycast.ts`**
   - `digRaycastView`: validates `view.pos.{ts0,s,u,h}`, `view.yaw`, `view.pitch`, and `maxReachM > 0` before calling `viewDirection`/`pointAlongRay`, returning strictly finite `pos`, `digAnchor`, and `placeAnchor` coordinates instead of `NaN` from `0 * NaN`.
3. **`packages/sim/src/digging/state.ts`**
   - `setDigBrush`: enforces `patch.fillMaterial <= 254` alongside integer `>= 0` when `world.ring` is not yet attached, matching `sanitizeFillMaterial` and the uint8 material buffer invariant (`255` = inherit).
4. **`packages/sim/src/digging/system.ts`**
   - `exportWorldDigSnapshot`: checks `!diggingEnabled(world) || !world.ring || !rt?.store || rt.ring !== world.ring || rt.store.editedChunkCount === 0` so disabling digging or switching rings never exports stale chunks from a previous ring before the next `system.tick`.
5. **`packages/sim/src/digging/digging.test.ts`**
   - Added 3 targeted regression tests covering all 4 fixes.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/sim run lint`: PASS (`biome check`, 0 issues)
- `pnpm --filter @arcward/sim exec vitest run --project node`: 19/19 active files (1 skipped), 145/145 tests PASS (`digging.test.ts`: 16/16 PASS; `digging.tick idle: 0.24 us/tick`, `dig apply warm: 0.33 ms`)
