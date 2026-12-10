# Log: Zero-import WAT/WASM Placement Kernel for `@arcward/render/lagoon-turtles`

- **Agent:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-wasm-render-lagoon-turtles-kernel` (off `origin/main` `803dd878`)
- **Date:** 2026-12-09

## What Was Done

Added a zero-import WebAssembly spatial cell-hashing & instance-packing kernel for `packages/render/src/lagoon-turtles/`, eliminating JS `BigInt` allocations on cold shallow-reef scans and accelerating warm 60 Hz insertion sorting & `Float32Array` packing with transparent pure-TS fallback:

- `packages/render/src/lagoon-turtles/wasm/turtles-kernel.wat` + `turtles-kernel.wasm`: `2,946` bytes (`<= 4,096 B`), zero host imports, single static 1-page (`65,536 B`) memory (`0` `memory.grow`), exports `memory`, `prep_cells`, `expand_cells`, and `pack_instances`, native `i64` SplitMix64 (`hash_to_unit` `0`-ULP match with `BigInt` reference), Veltkamp IEEE-754 `floorMod` / `wrapDeltaS`, Option B cylinder glass window exclusion, and closest-first insertion sort + 12-float instance packing.
- `packages/render/src/lagoon-turtles/wasm/build.ts` & `bytes.ts`: `wat2wasm` compilation + `resolveWat2Wasm() !== null`-guarded `--check`.
- `packages/render/src/lagoon-turtles/wasm/runtime.ts`: pure-JS `B64_LUT` decoder (zero `atob`/`Buffer`), multi-scratch `WeakMap` version cache (`cachedOwner` + `cachedVersion`), `beginLagoonTurtlesColdScanWasm`, `packLagoonTurtlesWasm`, and transparent pure-TS fallback.
- `packages/render/src/lagoon-turtles/placement.ts`: routed cold scan (`prep_cells` -> injectable `heightSampler` -> `expand_cells`) and warm frame pack (`pack_instances`) with exact fallback equivalence (`0` edits to `pass.ts` or `lagoon-turtles.wgsl`).
- `packages/render/src/lagoon-turtles/wasm/wasm.test.ts`: synchronous binary cap (`<= 4,096 B`), zero-import & static 1-page memory checks, `0`-ULP `Uint32Array` bit-parity across small/great/seam-wrapped/Option B bands, probe-count equivalence, missing/throwing `WebAssembly` fallback + multi-scratch isolation, and Rule-9 `measureBudget` benchmarks.

## Measurements (`@arcward/perfkit` `measureBudget`)

- Binary size: `2,946` bytes (`<= 4,096 B`, `0` imports, `65,536` B static memory)
- Warm 60 Hz frame pack (`packLagoonTurtlesInto`): WASM `1.059 us` vs TS `2.733 us` (`2.58x` speedup; 10x Rule-9 CI cap `1500 us`)
- Cold shallow-reef cell scan (`packLagoonTurtlesInto`, `!cacheHit`): WASM `11.468 us` vs TS `87.798 us` (`7.66x` speedup; 10x Rule-9 CI cap `5000 us`)

## Checks Verified

- `node packages/render/src/lagoon-turtles/wasm/build.ts --check`: passed (`2946 bytes (<= 4096)`)
- `pnpm --filter @arcward/render exec biome check src/lagoon-turtles`: passed (`8` files clean)
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/lagoon-turtles`: passed (`2` files, `10` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: passed (`271 passed (271)`, `1679 passed (1679)`)
- `node tools/check/src/cli.ts`: passed (`17/17` checks)
- `pnpm --filter @arcward/web build`: built cleanly (`1.19s`)
