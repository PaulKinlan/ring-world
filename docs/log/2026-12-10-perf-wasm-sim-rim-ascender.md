# 2026-12-10 — Hand-Written WAT/WASM Physics Kernel for `@arcward/sim` Rim-Ascender (`Refs #173`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), worker `render-trees`
- **Branch:** `antigravity/perf-wasm-sim-rim-ascender` (from `origin/main` `d471ea712`)
- **Scope (`9` files, strictly inside `packages/sim/src/rim-ascender/` + log):**
  - `packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wat`
  - `packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wasm` (`4,029 B <= 4,096 B`)
  - `packages/sim/src/rim-ascender/wasm/build.ts`
  - `packages/sim/src/rim-ascender/wasm/bytes.ts`
  - `packages/sim/src/rim-ascender/wasm/runtime.ts`
  - `packages/sim/src/rim-ascender/model.ts`
  - `packages/sim/src/rim-ascender/public.ts`
  - `packages/sim/src/rim-ascender/wasm.test.ts`
  - `docs/log/2026-12-10-perf-wasm-sim-rim-ascender.md`
  - Zero edits to `packages/sim/src/index.ts` (already re-exports `./rim-ascender/public.ts`), `packages/sim/src/coriolis-hops/`, `packages/sim/src/hydro-skimmer/`, `packages/core/`, `apps/web/`, `README.md`, or `pnpm-lock.yaml`.

## What changed

### 1. Zero-Import Hand-Written WAT/WASM Kernel (`packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wat`)
- Compiled with `wat2wasm` to **`4,029 B`** (`<= 4,096 B` synchronous main-thread/Worker cap), **`0` WASM imports**, static 1-page **`65,536 B`** linear memory (`(memory (export "memory") 1 1)`, `0` `memory.grow`), exporting `memory`, `solve_climb_profile`, and `solve_reentry_profile`.
- Uses native IEEE-754 `f64.sqrt`, overflow-safe `$hypot3`, Cody-Waite `ln(2)` range-reduced 13-term Horner `$exp`, and binary64 exponent-extracted 9-term odd-series `$ln` matching `exactAscenderExp`/`exactAscenderLn` bit-for-bit.
- Static 1-page linear memory layout (`46,336 B` used, `19,200 B` headroom):
  - `0..151`: scalar result header (`17` `f64` for climb, `11` `f64` for re-entry).
  - `160..255`: internal climb-eval & trapezoidal kinematics scratch.
  - `256..9471`: climb sample output (`<= 128` samples, `64 B` stride) or Pass-2 downsampled re-entry samples (`<= 128` samples, `72 B` stride).
  - `9472..46335`: Pass-1 raw re-entry sample buffer (`512` slots, `72 B` stride); runs with `> 512` steps transparently execute deterministic Pass-2 in-place downsampling directly into `256..9471` with zero extra memory.

### 2. Pure-JS Runtime & Transparent Fallback (`runtime.ts`, `model.ts`, `public.ts`)
- Pure-JS RFC 4648 base64 decoder (`decodeBase64Pure` via `B64_LUT`, zero runtime `atob` or `Buffer.` usage).
- Zero hot-loop JS allocations: reuses pre-bound `Float64Array` views over the 1-page linear memory and a module-level `reentryScratch` record; `offsetRimAscenderPosInPlace` preserves exact `ts0 = 1e308` & `s = 0` seam wraps.
- Exported `isRimAscenderWasmAvailable`, `isRimAscenderWasmEnabled`, and `setRimAscenderWasmEnabled` via `packages/sim/src/rim-ascender/public.ts` (re-exported by `packages/sim/src/index.ts`).
- Transparently falls back to the exact pure-TS implementation whenever `WebAssembly` is missing/throws or `setRimAscenderWasmEnabled(false)` is active.

## Verification

### Off-GPU verification (pre-`[gpu-lock]`)
- `node packages/sim/src/rim-ascender/wasm/build.ts --check`: PASS (`rim-ascender-kernel.wasm` `4,029 B <= 4,096 B`, bit-exact vs `.wat` & `bytes.ts`)
- `pnpm exec biome check --write --vcs-enabled=false packages/sim/src/rim-ascender/`: PASS (`8` files clean)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node src/rim-ascender/rim-ascender.test.ts src/rim-ascender/wasm.test.ts`: PASS (`2/2` files, `10/10` tests in `407 ms`)
  - Differential parity across 7 specs (`bishop`, `small`, `orbital`, `tuned`, `great`, airless, dense), vertical & spill-mountain ramps, zero-gain & short climbs, overspeed `12 km/s` re-entry, Pass-2 `> 512`-step downsampling, `[0, 1, 2, 16, 128]` sample counts, `ts0 = 1e308`/`s = 0` wraps, and `-0`/`NaN`/malformed guards:
    - **`maxClimbErr = 4.441e-16`** (`< 1e-12`)
    - **`maxReentryErr = 4.408e-15`** (`< 1e-12`)
  - Wall-clock Rule-9 `measureBudget` (`solveRimClimbProfile` + `solveRimReentryProfile`, `factor = 1.00`):
    - **WASM:** **`0.0117 ms/call`** (`norm = 0.0117 ms/call`, vs `0.05 ms` real / `0.50 ms` 10x CI cap)
    - **Pure TS:** **`0.0458 ms/call`**
    - **Measured speedup:** **`3.90x`** (`2.98x–3.90x` across runs)
  - `rim-ascender.test.ts` full `eval+launch+reentry`: **`raw = 0.0111 ms/call`**, **`norm = 0.0111 ms/call`** (`factor = 1.00`)
- `pnpm check --browser=none --no-shared-browser`: PASS in `28 s`:
  - Repo checks: `17/17` passed (`3.7 s`, incl. `wasm-budget`, `exports`, `determinism`, `layers`, `pr-quality-guards`)
  - Typecheck, lint, Node tests, and build (affected): `11/11` tasks passed in `23.4 s` (`@arcward/sim:lint` `353` files clean, `@arcward/sim:typecheck`, `@arcward/sim:test:node` `81 passed | 1 skipped (82)` files / `624 passed | 1 skipped (625)` tests, `@arcward/web:typecheck`, `@arcward/web:build`, `@arcward/web:test:node` `264/264` files / `1505/1505` tests, `@arcward/collector:test:node` `34/34` files / `278/278` tests)
- Hygiene scan: `0` `/Users/` paths, `0` `#8544` IP hits, `0` runtime `atob`/`Buffer.` usage.

### Full GPU `pnpm check` (under `[gpu-lock CLAIM]` on latest `origin/main` `61f5bf8e1`)
- Merged `origin/main` (`61f5bf8e1`) cleanly into `antigravity/perf-wasm-sim-rim-ascender` (`4ff02852b`), `pnpm install --frozen-lockfile --prefer-offline` up to date, `node packages/sim/src/rim-ascender/wasm/build.ts --check` PASS (`4,029 B <= 4,096 B`).
- `pnpm check` passed on `4ff02852b` in `34 s`:
  - Repo checks: `17/17` passed (`3.1 s`)
  - Typecheck, lint, Node tests, and build (affected): `11/11` tasks passed in `25.1 s` (`@arcward/sim:lint` `357` files clean, `@arcward/sim:test:node` `82 passed | 1 skipped (83)` files / `628 passed | 1 skipped (629)` tests, `@arcward/web:test:node` `265/265` files / `1,510/1,510` tests + `vite build`, `@arcward/collector:test:node` `37/37` files / `286/286` tests + dry-run build `5.5 s`)
  - Browser tests (`@arcward/sim`): `1 passed (1)` file / `3 passed (3)` tests (`src/core/worker.browser.test.ts`) in `3.31 s` (`4.4 s` total)
