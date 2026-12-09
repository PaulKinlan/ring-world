# 2026-12-09 — `perf-1203-worldgen-overview-wasm` (`packages/worldgen/src/overview/wasm/**`)

**Agent:** `[antigravity gemini-4-neon-xhigh]`
**Closes:** `#1203`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) kernel accelerating `@arcward/worldgen` whole-ring overview map generation (`generateOverview`) while preserving 0-ULP bit-exact parity with `sampleCoarse` and `golden/1-dev/overview.json`.

## Files Changed

- `packages/worldgen/src/overview/wasm/overview-kernel.wat` — hand-written WAT kernel compiled via `wat2wasm` (wabt 1.0.42) to **`2,778 bytes`** (`<= 4,096 B` synchronous main-thread/worker compilation cap, zero external imports, 2 pages = 128 KiB linear memory):
  - **Zero per-texel JS heap allocations:** replaces up to 524,288 `sampleCoarse` object + `[r, g, b]` array allocations (`~1.05M` short-lived allocations per `great` / `tuned` overview) with 4,096-texel linear-memory row chunks.
  - **Row-hoisted builder + gradient cell caching:** computes `evalBuilderRowTerms`, `evalRimScale`, `rimSlope`, `snowLineForUAbs`, and per-octave row floor/quintic-v once per row chunk, and register-caches 3-octave builder lattice cell gradients across contiguous same-cell texel spans.
  - **Horizontal 3-cell Voronoi province slide:** caches the 9 province Voronoi sites per row cell and slides columns `(1, 2) -> (0, 1)` when `ix === prevIx + 1` (hashing 3 new cells instead of 9, 3× fewer hashes on dense `great`/`orbital` rings).
  - **Bit-exact RGBA8 packing:** `$packChannel` implements ECMAScript `Math.round(clamp(v, 0, 1) * 255)` (ties toward `+Infinity`, avoiding WASM `f64.nearest` round-to-even divergence).
- `packages/worldgen/src/overview/wasm/overview-kernel.wasm` — compiled binary (`2,778 B`, `WebAssembly.validate` PASS).
- `packages/worldgen/src/overview/wasm/build.ts` — reproducible `wat2wasm` compiler with `--check` parity verifier and `<= 4,096 B` cap enforcement.
- `packages/worldgen/src/overview/wasm/bytes.ts` — generated base64 embedding for synchronous bundle-free loading across main threads, Web Workers, and Node.
- `packages/worldgen/src/overview/wasm/runtime.ts` — zero-alloc steady-state linear-memory views, per-`ringKey` table cache, and clean `try/catch` pure-TS fallback for environments without dynamic Wasm compilation (`workerd`).
- `packages/worldgen/src/overview/overview.ts` — wires `generateOverview` through `fillOverviewBandWasm` with transparent pure-TS fallback (`generateOverviewTs` internal reference export).
- `packages/worldgen/src/overview/wasm.test.ts` — validates sync Wasm size/compile, bit-exact (`Int32Array` height bits + `Uint8Array` RGBA8 bytes) parity across all 5 presets, multi-chunk non-power-of-two width (`4157×15` row slice `[2, 13)`), and `condition: 'wrecked'` foundation rings, plus `@arcward/perfkit` `measureBudget` speedup verification (`0` `performance.now()`).

## Measurements

### Node (`vitest --project node src/overview/wasm.test.ts`, `@arcward/perfkit` `measureBudget`, 8-row full-width band scaled to full overview, `budget = 300 ms`)

| Preset (Dimensions) | Pure TS (`generateOverviewTs`) | WAT/WASM (`generateOverview`) | Speedup |
| --- | ---: | ---: | ---: |
| `great (16384×32)` | `362.99 ms` | **`25.26 ms`** (`25.26 ms` norm) | **`14.37x`** |
| `tuned (8192×64)` | `365.26 ms` | **`17.67 ms`** (`17.67 ms` norm) | **`20.67x`** |
| `orbital (8192×32)` | `180.94 ms` | **`26.71 ms`** (`26.71 ms` norm) | **`6.78x`** |
| `small (4096×64)` | `182.84 ms` | **`10.75 ms`** (`10.75 ms` norm) | **`17.01x`** |

### Headless Chromium (`vitest --project chromium-isolated src/overview/worker.browser.test.ts`, `runner 1.00`, `budget = 300 ms`)

| Preset (Dimensions) | Before (`pool(4w)` / `single`) | After WAT/WASM (`pool(4w)` / `single`) | Pool Speedup |
| --- | ---: | ---: | ---: |
| `great (16384×32)` | `21.6 ms` / `79.0 ms` | **`6.6 ms`** / **`26.0 ms`** | **`3.27x`** |
| `tuned (8192×64)` | `18.2 ms` / `70.0 ms` | **`4.9 ms`** / **`18.0 ms`** | **`3.71x`** |
| `orbital (8192×32)` | `11.8 ms` / `42.0 ms` | **`7.1 ms`** / **`28.0 ms`** | **`1.66x`** |
| `small (4096×64)` | `14.7 ms` / `35.0 ms` | **`3.0 ms`** / **`10.0 ms`** | **`4.90x`** |

(`golden.browser.test.ts` matched bit-for-bit in `37 ms`; `inland-water.browser.test.ts` passed with identical texel counts across `bishop` and `tuned`.)

## Verification

- `node packages/worldgen/src/overview/wasm/build.ts --check`: `overview-kernel.wasm: 2778 bytes (<= 4096)`, PASS
- `pnpm biome check packages/worldgen/src/overview/`: `19 files`, `0` warnings/errors
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl, lockfile, decisions` PASS
- `pnpm turbo run typecheck lint --affected`: `6/6` PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `32 passed | 1 skipped (33)` (`207 passed | 1 skipped`) PASS (`wasm.test.ts` `3/3` in `1.59 s`)
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/overview/{golden,inland-water,worker}.browser.test.ts`: `3/3` (`4/4`) PASS in `3.80 s`
- `pnpm --filter @arcward/web build`: `490 modules`, `559 ms`, PASS
