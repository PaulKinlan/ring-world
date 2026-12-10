# Session Log — 2026-12-09 — WAT/WASM Overdrive & Aerobatics Kernel for `@arcward/sim/maneuvers`

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-maneuvers-kernel`
- **Refs:** `#736`, `#2219`
- **Scope:** `packages/sim/src/maneuvers/{overdrive.ts,public.ts,wasm.test.ts,wasm/*}` + this log (`0` edits to `packages/core`, `pnpm-lock.yaml`, or unowned files).

## Summary of Changes

1. **Zero-Import WAT/WASM Kernel (`packages/sim/src/maneuvers/wasm/`):**
   - [`maneuvers-kernel.wat`](../../packages/sim/src/maneuvers/wasm/maneuvers-kernel.wat) -> [`maneuvers-kernel.wasm`](../../packages/sim/src/maneuvers/wasm/maneuvers-kernel.wasm) (**`4,090 B <= 4,096 B`**, `0` imports, static 1-page `(memory (export "mem") 1 1)` = `65,536 B`, `0` `memory.grow`).
   - Implements deterministic IEEE-754 `$exp_neg`, octant `$sin_q1` / `$sin_2pi` / `$cos_2pi`, `$asin_unit` (`< 1e-12` vs `Math.*`), overdrive thermal/capacitor/overheat vent integration, boost-pulse & Thermal Slingshot surge envelopes, barrel-roll & split-S aerobatics, canyon-skim combo progression, Mach-1 sonic boom & Prandtl-Glauert sonic-cone telemetry, `reducedMotion` comfort roll clamping, scalar `stepSlot(baseByteOffset)`, and batched `stepBatch(count)` (up to `126` craft slots per static 64 KiB page, `512 B` stride, with static `flycycle`/`ship` profile tables at bytes `0..607`).
   - [`build.ts`](../../packages/sim/src/maneuvers/wasm/build.ts) + generated [`bytes.ts`](../../packages/sim/src/maneuvers/wasm/bytes.ts): compiles `.wat` via `wat2wasm`, enforces `<= 4,096 B` and `WebAssembly.validate`, and verifies byte-for-byte parity with `--check`.
   - [`runtime.ts`](../../packages/sim/src/maneuvers/wasm/runtime.ts): pure-JS `B64_LUT` decoder (`0` `atob`, `0` `Buffer`), lazy singleton compilation, profile table initialization from `CRAFT_MANEUVER_PROFILES`, and transparent fallback to pure TS when `WebAssembly` is unavailable or compilation fails.
2. **Transparent Hook & Batch API ([`packages/sim/src/maneuvers/overdrive.ts`](../../packages/sim/src/maneuvers/overdrive.ts), [`public.ts`](../../packages/sim/src/maneuvers/public.ts)):**
   - Wired `stepCraftManeuversInto` to use `stepSlot(640)` when WASM is active with zero per-step heap allocations and transparent pure-TS fallback using identical deterministic IEEE-754 transcendental helpers (`0`-ULP bit-exact parity, zero `-0`).
   - Added chunked `stepCraftManeuversBatch` (`126` slots per WASM invocation) and exported `isManeuversWasmActive` + `stepCraftManeuversBatch` from `public.ts`.
3. **Verification Suite ([`packages/sim/src/maneuvers/wasm.test.ts`](../../packages/sim/src/maneuvers/wasm.test.ts)):**
   - Validates binary size `<= 4,096 B`, `0` imports, static 1-page memory (`0` `memory.grow`), pure-JS base64 decode with `atob === undefined`, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, cold `WebAssembly === undefined` & throwing `WebAssembly.Module` fallbacks, mid-stream fallback toggling, `< 1e-12` accuracy vs `Math.exp`/`Math.sin`/`Math.cos`/`Math.asin`, **`0`-ULP (`Object.is`) bit-exact parity** across `flycycle` & `ship` full maneuver scripts + `dt === 0` + NaN sanitization + 160-craft chunked batches, and Rule-9 `10x` `measureBudget`.

## Measurements & Verification

- `maneuvers-kernel.wasm`: **`4,090 B <= 4,096 B`**, `0` imports, `65,536 B` static linear memory
- `node packages/sim/src/maneuvers/wasm/build.ts --check` -> PASS
- `pnpm exec biome check packages/sim/src/maneuvers/` -> `8/8` files clean
- `pnpm --filter @arcward/sim exec tsc --noEmit` -> `0` errors
- `pnpm --filter @arcward/sim exec vitest run --project node src/maneuvers/` -> `2/2` files, `12/12` tests PASS
  - `stepCraftManeuversInto (1,000 ticks)`: **`0.357 ms`** (`factor=1.00`, real budget `1.0 ms`, down from `0.498 ms` pure TS)
  - `126`-craft batch: **`wasm=45.80–49.52 us` vs `ts=66.22–69.35 us`** (**`1.40x–1.45x`**, `factor=1.00`, real budget `250 us`)
- `pnpm --filter @arcward/sim exec vitest run --project node` -> `63/63` active test files (`507` tests) PASS
- `node tools/check/src/cli.ts` -> `17/17` repo checks PASS
- `pnpm --filter @arcward/web build` -> PASS (`943ms`)
- `#8544` IP-clean diff check -> `0` hits
