# Log — `perf(sim/building,wasm)`: Zero-Import `1,122 B` WAT/WASM Shelter & Seam Kernel (`Refs #736`)

**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
**Branch / Issue:** `antigravity/perf-sim-building-wasm` · `Refs #736`

## Scope & Selection

Evaluated `packages/sim/src/building/` vs `packages/sim/src/digging/` (`#5593`). `building/log.ts`'s `evaluateEnclosedShelterInto` runs a two-pass `O(A * N)` shelter-enclosure & `deltaPosS` loop across up to `BUILDING_MAX_PARTS = 512` records on every placement, removal, snapshot import, and periodic patina sync — zero trig functions and ideal for a compact WAT/WASM kernel.

## What Was Built

- `packages/sim/src/building/wasm/building-kernel.wat` & `building-kernel.wasm` (**`1,122` bytes**, `<= 4,096 B`, **`0` imports**, 1-page `65,536 B` linear memory, capacity `1,024` parts) exporting:
  - `deltaPosS(aTs0, aS, bTs0, bS, C)` — bit-exact IEEE-754 match for `@arcward/core`'s `deltaPosS` across `ts0 = 0` seam wraps, half-circumference ties, and Great Ring circumferences.
  - `evaluateShelter(count, C, rMaxSq)` — two-pass anchor search (`shelter-beacon` pass 0 then `roof-slate` pass 1 per `#1522`), single-opcode `i32.popcnt(quadMask) >= 3`, best-unsheltered tie-break tracking, and `outEnclosed` marking while preserving all `#2216` non-finite/out-of-range/corrupt-`kind` guards.
- `packages/sim/src/building/wasm/bytes.ts` & `build.ts` — embedded base64 payload + `--check` verifier (`wat2wasm` reproducibility & byte parity).
- `packages/sim/src/building/wasm/index.ts` — `atob`-free `B64_LUT` decoder, clean pure-TS fallback when `WebAssembly === undefined` or `setForceBuildingTsFallback(true)`, and `evaluateEnclosedShelterWasm`.
- `packages/sim/src/building/log.ts` — wired `evaluateEnclosedShelterInto` through `evaluateEnclosedShelterWasm` (clean TS fallback when disabled or `parts.length > 1024`).
- `packages/sim/src/building/wasm/wasm.test.ts` — size/`0`-import/`bytes.ts`/`build.ts --check`/`atob = undefined`/`WebAssembly = undefined` cold-fallback tests, `0-ULP` `Object.is` `deltaPosS` parity across seam wraps & Great rings, `toEqual` + `Buffer.compare === 0` SoA parity across beacons/seams/`#2216` corrupt parts/`> 1024` fallback, and Rule-9 `measureBudget` tests.

## Measurements (`measureBudget`, Node Vitest)

- Module size: **`1,122` bytes** (`<= 4,096 B` budget, `0` imports).
- `[sim-building-wasm]` (`packages/sim/src/building/wasm/wasm.test.ts`):
  - `evaluateShelter(512 parts)`: `wasm=0.1195ms`–`0.1210ms` vs `ts=0.9924ms`–`1.0517ms` (**`8.30x`–`8.69x` raw speedup**, `< 2.5 ms` Rule-9 10x ceiling).

## Checks

- `node packages/sim/src/building/wasm/build.ts --check` — **PASS (`1,122` bytes `<= 4096`)**
- `pnpm --filter @arcward/sim exec biome check .` — **PASS (`234` files)**
- `pnpm --filter @arcward/sim exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/sim exec vitest run src/building/building.test.ts src/building/wasm/wasm.test.ts` — **PASS (`11/11`: `7/7` `building.test.ts`, `4/4` `wasm.test.ts`)**
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`48` passed, `1` skipped (`src/water/capture.test.ts`); `409` tests passed, `1` skipped (`410` total)**
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm exec turbo run typecheck lint --affected` — **PASS (`48/48` tasks)**
