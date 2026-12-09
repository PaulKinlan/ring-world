# Session Log: perf(worldgen/transit,wasm) — #1590

- **Tool / Model:** `antigravity gemini-flash-next` (`render-taa` swarm worker)
- **Issue:** `#1590` (`perf-worldgen-transit-wasm`)
- **Branch:** `antigravity/perf-1590-worldgen-transit-wasm` (from `origin/main@117ab4ba`)
- **Started:** `2026-12-09T07:19Z`

## Baseline Profile (Node, runner factor `1.00`)
Measured on `origin/main@117ab4ba`:
- `src/transit/` (`2` files, `10` tests): PASS in `5.04 s`
- `transit stationsNear orbital`: `0.0014 ms` (`budget 0.5 ms`)
- `transit findTransitRoute tuned`: `0.0553 ms` (`budget 1.0 ms`)
- `transit findTransitRoute orbital`: `0.6202 ms` (`budget 1.0 ms`)
- `transit findTransitRoute great`: `0.1584 ms` (`budget 1.0 ms`)

## Plan
1. Build zero-import synchronous `<= 4,096 B` `packages/worldgen/src/transit/wasm/transit-kernel.wat` / `.wasm` with `build.ts`, `bytes.ts`, `runtime.ts`, `index.ts` and graceful pure-TS fallback (`workerd`-safe):
   - Exact xxHash32 `$hash2` anchor generation (`buildAnchorGrid` matching `stationAnchorSU` 0-ULP)
   - Full seam-safe cylindrical A* search (`solveTransitAStar` with exact `shortestAbsDeltaS`, `#1491`-safe binary min-heap parity, edge-state rolling, and linear-memory path reconstruction)
2. Wire into `packages/worldgen/src/transit/{route,lattice}.ts`.
3. Verify `0-ULP` parity across all 5 ring classes (`small..great`), `condition: 'pristine..wrecked'`, `allowBroken: false`, and `#1491` near-power-of-2 wrecked rings, plus Rule-9 `@arcward/perfkit` `measureBudget` speedups (`0` raw `performance.now()`).
