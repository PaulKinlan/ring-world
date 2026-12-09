# 2026-12-09 — Harden `@arcward/sim` digging boundaries (`edit-log.ts` & `raycast.ts`)

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)
- **Branch:** `antigravity/fix-sim-digging-guards` (split cleanly from `@verifier-2 [pre-approved]` `aa459cd7` to stay 100% disjoint from external `#2215`/`#2216`)
- **Scope:** `packages/sim/src/digging/{edit-log,raycast,digging.test}.ts`

## What changed

1. **`packages/sim/src/digging/edit-log.ts`**
   - Guarded nullish `op` / `op.centre` in `cloneOp()` (throws `RangeError` instead of `TypeError`).
   - Guarded degenerate `ctx.spec.circumferenceM`, `ctx.tilesAround0`, `nCs`, non-finite `normCentre`, and non-finite `side * side * side` in `captureAffectedBefore()`.
   - Guarded non-array `entries` and nullish/missing-`op` elements in `replayEdits()`.
   - Rejected `Array.isArray(snapshot)` cleanly with `RangeError` in `stageDigSnapshot()`.

2. **`packages/sim/src/digging/raycast.ts`**
   - Guarded nullish `ctx`, `ctx.spec`, `view`, and `view.pos` in `digRaycastView()`.
   - Validated finiteness of `safeCandidate`, `rawEnd`, `startPos`, `rawHit.distM`, `rawHit.pos`, `rawDig`, `rawPlace`, and `rawNormHit` so malformed raycast returns or extreme coordinates never propagate `NaN`/`Infinity`.

3. **Regression tests (`packages/sim/src/digging/digging.test.ts`)**
   - Added unit coverage for all newly guarded boundaries.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors)
- `pnpm exec biome check packages/sim/src/digging`: PASS (`0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node src/digging/digging.test.ts`: **1/1 file, 20/20 tests PASS**
