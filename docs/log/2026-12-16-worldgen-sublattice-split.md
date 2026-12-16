# Session log: modularize `packages/worldgen/src/water/fine/sublattice.ts` (#6959)

- **Date:** 2026-12-16
- **Issue:** #6959 (Refs #5374)
- **Branch:** `antigravity/worldgen-sublattice-split-6959`

## Summary

Split `packages/worldgen/src/water/fine/sublattice.ts` (`1,558` LOC — largest remaining god-file in `packages/worldgen` after `#6903`) into 6 strictly acyclic modules all `<= 520` LOC (`<= 600` LOC ceiling), preserving all 23 exports (`3` types + `20` constants/functions) and bit-for-bit `@arcward/detmath` determinism identically:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/worldgen/src/water/fine/sublattice-types.ts` | `182` | Fine-lattice constants, `SubCrossing` / `LatticeGrid` / `SubLattice` types, sizing & interior rim helpers |
| `packages/worldgen/src/water/fine/sublattice-crossings.ts` | `360` | Coarse-grid adapter, deterministic boundary crossings, and fine sub-cell ground/nearest queries |
| `packages/worldgen/src/water/fine/sublattice-flood.ts` | `444` | `SubHeap` priority-flood routing, inflow capping, topological f32 accumulation, and closed-basin lakes |
| `packages/worldgen/src/water/fine/sublattice-build.ts` | `520` | `buildSubLattice` / `buildSubLatticeTs` setup, flood delegation, lake finish, and channel geometry |
| `packages/worldgen/src/water/fine/sublattice-cache.ts` | `222` | Per-`RingContext` LRU caches, `resolveCoarseCell`, `fineSubLatticeAt`, and cache reset |
| `packages/worldgen/src/water/fine/sublattice.ts` | `27` | Thin facade re-exporting all 23 public symbols (`3` types + `20` constants/functions) |

Graduated `packages/worldgen/src/water/fine/sublattice.ts` (`1,558` LOC cap) completely out of `tools/check/src/ratchets/god-files-allowlist.json`.
