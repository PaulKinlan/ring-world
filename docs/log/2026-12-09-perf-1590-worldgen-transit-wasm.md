# Session Log: perf(worldgen/transit,wasm) — #1590

- **Tool / Model:** `antigravity gemini-flash-next` (`render-taa` swarm worker)
- **Issue:** `#1590` (`perf-worldgen-transit-wasm`)
- **Branch:** `antigravity/perf-1590-worldgen-transit-wasm` (from `origin/main@117ab4ba`)
- **Completed:** `2026-12-09T07:23Z`

## What Was Built
1. **`packages/worldgen/src/transit/wasm/`**:
   - `transit-kernel.wat` / `transit-kernel.wasm` (**`2,543 B <= 4,096 B`**, zero external host imports, synchronous `new WebAssembly.Module` load):
     - Exact xxHash32 `$hash2` & `$toUnit` matching `@arcward/rng` bit-for-bit
     - `buildAnchors` generating all `cols * rows` (`<= 8,192`) `(anchorS, anchorU)` coordinates bit-exact with `stationAnchorSU`
     - `segmentState` & `solveTransitRoute` running seam-safe cylindrical A* search (`shortestAbsDeltaS`, broken/degraded edge penalties, exact `#1491`-safe 32,768-slot binary min-heap parity, and forward path/line/state reconstruction into linear memory)
   - `build.ts`, `bytes.ts`, `runtime.ts`, `index.ts` with transparent pure-TS fallback (`setForceTransitTsFallback` tested) for environments disallowing dynamic Wasm compilation (`workerd`).
2. **Wired cleanly into `packages/worldgen/src/transit/route.ts`** via shared `buildTransitRoute` helper (`0` edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `index.ts`, or `golden/**`).
3. **Added `packages/worldgen/src/transit/wasm.test.ts`** verifying `<= 4,096 B`, `0-ULP` parity across all 5 ring classes & all conditions (`pristine`, `weathered`, `failing`, `wrecked`, `#1491` `204x5`), seam `cellS=0` routes, `allowBroken: false`, and `@arcward/perfkit` `measureBudget` Rule-9 speedups (`0` raw `performance.now()`).

## Verified Measurements (Node, runner factor `1.00`)
- `node packages/worldgen/src/transit/wasm/build.ts --check`: `transit-kernel.wasm = 2,543 B (<= 4,096)` PASS
- `vitest run --project node src/transit/` (`3/3` files, `13/13` tests):
  - `transit.test.ts` `findTransitRoute tuned`: **`0.0553 ms` -> `0.0164 ms` (`3.37x`)**
  - `transit.test.ts` `findTransitRoute orbital`: **`0.6202 ms` -> `0.2564 ms` (`2.42x`)**
  - `transit.test.ts` `findTransitRoute great`: **`0.1584 ms` -> `0.0518 ms` (`3.06x`)**
  - `wasm.test.ts` `findTransitRoute10(orbital 974x5)`: **`5.275 ms` -> `1.815 ms` (`2.91x`)**; `solveKernel20 = 2.173 ms`; `anchors20 = 0.021 ms`
