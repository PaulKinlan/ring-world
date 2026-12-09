# 2026-12-08 — `#794` Parallelize `trees/cull.wgsl` `csPrefixSum` across 256 threads

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/perf-794-trees-prefix-sum` (cleanly off `origin/main@442202b8` post-`#983`)
- **Issue:** `Refs #794`

## What changed

1. **Parallel Hillis-Steele `csPrefixSum` (`packages/render/src/trees/cull.wgsl`):**
   - Replaced the single-thread `@compute @workgroup_size(1)` serial loop (`256` mesh buckets + `64` impostor buckets) with a `@compute @workgroup_size(256)` workgroup-shared Hillis-Steele inclusive scan (`var<workgroup> prefixScan: array<u32, MESH_BUCKET_COUNT>`).
   - Preserves bit-identical clamping against `cfg.countsAndCaps.{z,w}` (`maxVisibleMesh`, `maxVisibleImpostor`), zeroing `CURSOR_OFFSET + b`, writing `BASE_OFFSET + b`, and filling `indirectArgs` (`DrawIndexedIndirectArgs` / impostor `DrawIndirectArgs`) while keeping `dispatchWorkgroups(1)` unchanged.

2. **WebGPU readback regression test (`packages/render/src/trees/pass.browser.test.ts`):**
   - Added `computes parallel csPrefixSum bucket offsets, indirect args, and cap clamping (#794)` dispatching `csPrefixSum` on WebGPU with sparse + overflowing mesh (`0..255`) and impostor (`256..319`) counts plus non-zero initial cursors, verifying exact agreement with the serial prefix sum and `indirectArgs` packing.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`339` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: PASS (`5/5` files, `30/30` tests in `394 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts`: PASS (`1/1` file, `7/7` tests in `1.42 s`, `[render-trees] warm encode CPU max=0.085 ms`, Apple Metal 3)

## Real GPU measurements (Apple Metal 3, headless Chrome 159.0.8154.6, `1920x1080`, `quality=high`, full 12-flag stack, 1.5 s/scene, `0` errors)

- `origin/main@442202b8` (before, `task-7946`) vs `antigravity/perf-794-trees-prefix-sum` (after, `task-7994`):
  - `ref-first-light`: `gpu.prepass 2.530 -> 2.131 ms` (`gpu.trees 1.049 -> 0.818 ms`, `tot 8.76 -> 7.26 ms`)
  - `ref-into-the-star`: `gpu.prepass 3.087 -> 2.606 ms` (`-15.6%`, `gpu.trees 1.534 -> 1.252 ms`, `tot 9.89 -> 8.41 ms`)
  - `ref-into-the-ground`: `gpu.prepass 2.228 -> 2.126 ms` (`gpu.trees 1.332 -> 1.270 ms`, `tot 10.61 -> 10.22 ms`)

## Left unfinished

- Leaving `#794` open (`Refs #794`) alongside `#991`.
