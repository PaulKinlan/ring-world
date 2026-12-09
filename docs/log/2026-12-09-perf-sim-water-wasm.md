# Log — `perf(sim/water,wasm)`: Zero-Import `2,678 B` WAT/WASM Swim & Wade Kernel (`Refs #736`)

**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
**Branch / Issue:** `antigravity/perf-sim-water-wasm` · `Refs #736`

## Scope & Pivot Note

Checked `packages/sim/src/player/capsule.ts` first: it already integrates `capsule-kernel.wasm` (`3,712 B`, `#1797`) via `getCapsuleWasmRuntime()` in `packages/sim/src/player/wasm.ts`. Per swarm instruction `#5464`, pivoted cleanly to `packages/sim/src/water/` on branch `antigravity/perf-sim-water-wasm`.

## What Was Built

- `packages/sim/src/water/wasm/water-kernel.wat` & `water-kernel.wasm` (**`2,678` bytes**, `<= 4,096 B`, **`0` imports**, 1-page `65,536 B` linear memory) exporting:
  - `expNeg(x)` — 11-term Horner Cody–Waite polynomial `e^(-x)` with IEEE-754 `2^k` scaling (`<= 1e-13` error across `[0, 709]`, `0` on `NaN`/`Inf`/`>= 708`, `1` on `<= 0`).
  - `beginSwimStep` & `resolveSwimHit` — `0`-alloc swim buoyancy/drag step, overflow-safe normal length check matching `Math.hypot` (`maxAbs` scaling), `1e-4 m` push-off, and hit-velocity/remainder projection.
  - `stepFlatSwimBatch` — multi-tick swim integrator with `bedH + SKIN_M` clamp and `1000 m` tile-carrying seam rebase across arbitrary circumference `C`.
  - `evalWaterWadeBatch(count)` — `<= 512`-lane SOA batch evaluation for walk/wade/swim classification, flow-adjusted movement vectors, and exact IEEE-754 `(1.4 - 0.4)` / `(1 - 0.4)` wade speed scaling (`Buffer.compare === 0` bit-exact vs TS).
- `packages/sim/src/water/wasm/bytes.ts` & `build.ts` — embedded base64 payload + `--check` verifier (`wat2wasm` reproducibility & byte parity).
- `packages/sim/src/water/wasm/index.ts` — `atob`-free `B64_LUT` decoder, clean pure-TS fallback when `WebAssembly === undefined` or `setForceWaterTsFallback(true)`, `evalWaterWadeBatch`, and `stepFlatSwimBatch`.
- `packages/sim/src/water/controller.ts` — wired `stepSwim` through `getWaterWasmRuntime()` (`beginSwimStep` + `resolveSwimHit`) with pure-TS fallback and all `#2201`/`#845` non-finite and degenerate-circumference guards intact.
- `packages/sim/src/water/wasm/wasm.test.ts` — module size/`0`-import/`bytes.ts`/`build.ts --check`/`atob = undefined`/`WebAssembly = undefined` cold-fallback tests, `expNeg` parity, bit-exact `evalWaterWadeBatch` parity, open-water/seam-wrap/`1 km` rebase/rise-dive/`stepSwim` parity, sloped-bank + extreme-normal parity, and Rule-9 `measureBudget` CPU budget & speedup checks.

## Measurements (`measureBudget`, Node Vitest)

- Module size: **`2,678` bytes** (`<= 4,096 B` budget, `0` imports).
- `[sim-water-wasm]` output (`packages/sim/src/water/wasm/wasm.test.ts`):
  - `wadeBatch(20x512)`: `wasm=0.0515ms` vs `ts=0.3506ms` (**`6.81x` raw speedup**, `< 1.0 ms` Rule-9 10x ceiling).
  - `flatSwimBatch(10x1000)`: `wasm=0.0736ms` vs `ts=0.2073ms` (**`2.81x` raw speedup**, `< 3.0 ms` Rule-9 10x ceiling).

## Checks

- `node packages/sim/src/water/wasm/build.ts --check` — **PASS (`2,678` bytes `<= 4096`)**
- `pnpm --filter @arcward/sim exec biome check .` — **PASS (`233` files)**
- `pnpm --filter @arcward/sim exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/sim exec vitest run src/water/water.test.ts src/water/wasm/wasm.test.ts` — **PASS (`30/30`: `24/24` `water.test.ts`, `6/6` `wasm.test.ts`)**
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`47` passed, `1` skipped (`src/water/capture.test.ts`); `393` tests passed, `1` skipped (`394` total)**
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm exec turbo run typecheck lint --affected` — **PASS (`44/44` tasks)**
