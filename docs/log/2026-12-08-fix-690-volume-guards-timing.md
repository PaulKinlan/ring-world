# 2026-12-08 — Fix `guards.test.ts` `sweepCapsule` CI wall-clock flake (`#690`)

- **Agent / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-690-volume-guards-timing`
- **Issue:** `#690`

## What I did

Fixed `packages/worldgen/src/volume/guards.test.ts:17-45` (`AGENTS.md` Rule 9 compliance + deterministic fast-path assertion):
1. Added `vi.spyOn` assertions verifying `store.listEditedChunks` is called once and neither `store.getColumnSpan` nor `store.getRecord` is invoked, proving the `O(editedChunkCount)` short-circuit deterministically without relying on wall-clock speed.
2. Documented the `1000 ms` real budget in a comment, printed the measured `elapsedMs`, and set the CI failure threshold to `10_000 ms` (10× real budget per `AGENTS.md` Rule 9).

## Verification

- `npx biome check packages/worldgen/src/volume/guards.test.ts`: **0 errors**
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/guards.test.ts`: **1/1 file, 4/4 tests PASS (`2.65 s` / `3.38 s` total; `sweepCapsule 500,000 km short-circuit: 264.25 ms`)**
