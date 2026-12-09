# 2026-12-09 — Fix worldgen transit A* binary heap capacity growth, canonical station ID parsing & non-finite ringPosFromAbs guards (#1491)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1491
- **Branch:** `antigravity/fix-1491-worldgen-transit-guards`

## Summary

Fixed three edge-case bugs in `packages/worldgen/src/transit/{route.ts,lattice.ts}` with zero golden-fingerprint regressions and zero steady-state heap allocations:

1. **Dynamic A* binary heap growth (`route.ts`):** Tracked `heapCap` separately from `scratchCap` and doubled `heapNode`/`heapF` inside `heapPush` when `heapSize >= heapCap`, eliminating silent TypedArray out-of-bounds truncation when lazy-deletion A* re-relaxes nodes on near-power-of-2 wrecked/failing rings.
2. **Strict canonical `parseStationId` validation (`lattice.ts`):** Verified `String(col) === colStr && String(cu) === cuStr` and rejected trailing `:` segments so non-canonical / whitespace IDs (`'st: : '`, `'st:00:0'`, `'st:+0:0'`, `'st:0:-0'`, `'st:1e1:0'`, `'st:0:0:extra'`) cleanly return `null`.
3. **Non-finite `ringPosFromAbs` coordinate guards (`lattice.ts`):** Sanitized non-finite `absS`, `u`, and `h` inputs to `0` so `NaN`/`Infinity` cannot propagate into `RingPos` fields.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/worldgen run typecheck`: PASS
- `pnpm --filter @arcward/worldgen run lint`: PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/transit/transit.test.ts src/transit/golden.test.ts`: **2/2 files, 10/10 tests PASS** (`stationsNear orbital = 0.0020 ms` vs `0.5 ms` budget; `findTransitRoute tuned = 0.0858 ms`, `orbital = 0.6316 ms`, `great = 0.1710 ms` vs `1.0 ms` budget; golden fingerprints unchanged)
