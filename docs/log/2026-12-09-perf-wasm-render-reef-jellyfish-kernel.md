# Log: Zero-import WAT/WASM Placement Kernel for `@arcward/render/reef-jellyfish`

- **Agent:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-wasm-render-reef-jellyfish-kernel` (off `origin/main` `e43d4785`)
- **Date:** 2026-12-09

## What Was Done

Added a zero-import WebAssembly spatial cell-hashing & instance-packing kernel for `packages/render/src/reef-jellyfish/`, eliminating JS `BigInt` allocations on cold lagoon scans and accelerating warm 60 Hz distance selection & `Float32Array` packing with transparent pure-TS fallback:

- `packages/render/src/reef-jellyfish/wasm/jellyfish-kernel.wat` + `jellyfish-kernel.wasm`: `3,079` bytes (`<= 4,096 B`), zero host imports, single static 1-page (`65,536 B`) memory (`0` `memory.grow`), exports `memory`, `prep_cells`, `expand_blooms`, and `pack_instances`, native `i64` SplitMix64 (`u01` `0`-ULP match with `BigInt` reference), Veltkamp IEEE-754 `floorMod`, Option B cylinder glass window exclusion, `Float32Array` selection sort & smoothstep distance fade packing.
- `packages/render/src/reef-jellyfish/wasm/build.ts` & `bytes.ts`: `wat2wasm` compilation + `resolveWat2Wasm() !== null`-guarded `--check`.
- `packages/render/src/reef-jellyfish/wasm/runtime.ts`: pure-JS `B64_LUT` decoder (zero `atob`/`Buffer`), multi-scratch `WeakMap` version cache (`cachedOwner` + `cachedVersion`), `beginReefJellyfishColdScanWasm`, `packReefJellyfishWasm`, and transparent pure-TS fallback.
- `packages/render/src/reef-jellyfish/placement.ts`: routed cold scan (`prep_cells` -> injectable `heightSampler` -> `expand_blooms`) and warm frame pack (`pack_instances`) with exact fallback equivalence (`0` edits to `pass.ts` or `reef-jellyfish.wgsl`).
- `packages/render/src/reef-jellyfish/wasm/wasm.test.ts`: synchronous binary cap (`<= 4,096 B`), zero-import & static 1-page memory checks, `0`-ULP `Uint32Array` bit-parity across small/great/seam-wrapped/Option B bands, probe-count equivalence, missing/throwing `WebAssembly` fallback + multi-scratch isolation, and Rule-9 `measureBudget` benchmarks.

## Measurements (`@arcward/perfkit` `measureBudget`)

- Binary size: `3,079` bytes (`<= 4,096 B`, `0` imports, `65,536` B static memory)
- Warm 60 Hz frame pack (`packReefJellyfishInto`): WASM `6.017 us` vs TS `13.441 us` (`2.23x` speedup; 10x Rule-9 CI cap `1500 us`)
- Cold shallow-lagoon cell scan (`packReefJellyfishInto`, `!cacheHit`): WASM `27.633 us` vs TS `257.368 us` (`9.31x` speedup; 10x Rule-9 CI cap `5000 us`)

## Checks Verified

- `node packages/render/src/reef-jellyfish/wasm/build.ts --check`: passed (`3079 bytes (<= 4096)`)
- `pnpm --filter @arcward/render exec biome check src/reef-jellyfish`: passed (`8` files clean)
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/reef-jellyfish`: passed (`2` files, `10` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: passed (`271 passed (271)`, `1676 passed (1676)`)
- `node tools/check/src/cli.ts`: passed (`17/17` checks)
- `pnpm --filter @arcward/web build`: built cleanly (`1.17s`)
