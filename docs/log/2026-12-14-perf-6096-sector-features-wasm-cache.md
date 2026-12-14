# 2026-12-14 — perf(worldgen): WASM 8-neighbor curvature & candidate scan + bounded sectorFeatureCache (#6096)

- **Issue:** `#6096` (`found`, `perf`, `size-M`): `sectorFeatures(new) grid-wasm` is `28.955 ms` p50 (`30.408 ms` p95) in `pnpm bench:logic`, running 8-neighbor curvature, `insertDiverse` sorts, and 10-step shore bisection in JS after the WASM grid fill while `ringContext(spec)` allocates a fresh object per call and misses `sectorFeatureCache` reuse.
- **Branch:** `antigravity/perf-6096-sector-features-wasm`
- **Owner / Tool:** `antigravity` (`gemini-4-hydrogen`)

## Planned Changes

- Move 8-neighbor curvature and candidate extraction into `packages/worldgen/src/features/wasm/features-grid-kernel.wat` (Fixed-Width `v128` SIMD where profitable, no Relaxed SIMD, bounded linear memory).
- Fix `sectorFeatureCache` reuse with a bounded, ring-scoped cache in `packages/worldgen/src/features/sector.ts` (zero unbounded cross-ring memory retention).
- Reduce `insertDiverse` / shore-bisection allocations while maintaining 100% deterministic parity with golden & worldgen tests.
- Measure before/after `bench:logic` `sectorFeatures(new)` p50/p95 and run full Stage 1 off-GPU + Stage 2 Chromium checks.
