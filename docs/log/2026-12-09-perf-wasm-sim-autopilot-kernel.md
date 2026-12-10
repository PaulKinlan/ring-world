# Session Log — 2026-12-09 — WAT/WASM Guidance Kernel for `@arcward/sim/autopilot`

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-autopilot-kernel`
- **Refs:** `#736`, `#2219`
- **Scope:** `packages/sim/src/autopilot/{autopilot.ts,public.ts,wasm.test.ts,wasm/*}` + this log (`0` edits to `packages/core`, `pnpm-lock.yaml`, or unowned files).

## Summary of Changes

1. **Zero-Import WAT/WASM Kernel (`packages/sim/src/autopilot/wasm/`):**
   - [`autopilot-kernel.wat`](../../packages/sim/src/autopilot/wasm/autopilot-kernel.wat) -> [`autopilot-kernel.wasm`](../../packages/sim/src/autopilot/wasm/autopilot-kernel.wasm) (**`3,753 B <= 4,096 B`**, `0` imports, static 1-page `(memory (export "mem") 1 1)` = `65,536 B`, `0` `memory.grow`).
   - Implements exact IEEE-754 `$fmod`, `@arcward/core`-identical `$floor_mod` and `$delta_pos_s`, overflow-safe `$hypot2`, octant + `pi/6` split degree-25 Taylor `$atan2`, scalar `stepSlot(baseByteOffset)`, and batched `stepBatch(count)` (up to `144` craft slots per static 64 KiB page, `448 B` stride).
   - [`build.ts`](../../packages/sim/src/autopilot/wasm/build.ts) + generated [`bytes.ts`](../../packages/sim/src/autopilot/wasm/bytes.ts): compiles `.wat` via `wat2wasm`, enforces `<= 4,096 B` and `WebAssembly.validate`, and verifies byte-for-byte parity with `--check`.
   - [`runtime.ts`](../../packages/sim/src/autopilot/wasm/runtime.ts): pure-JS `B64_LUT` decoder (`0` `atob`, `0` `Buffer`), lazy singleton compilation, and transparent fallback to pure TS when `WebAssembly` is unavailable or compilation fails.
2. **Transparent Hook & Batch API ([`packages/sim/src/autopilot/autopilot.ts`](../../packages/sim/src/autopilot/autopilot.ts), [`public.ts`](../../packages/sim/src/autopilot/public.ts)):**
   - Wired `stepFlightAutopilot` to use `stepSlot(0)` when WASM is active with zero per-step heap allocations and transparent pure-TS fallback using identical deterministic `detHypot2` / `detAtan2` arithmetic (`0`-ULP bit-exact parity).
   - Added chunked `stepFlightAutopilotBatch` (`144` slots per WASM invocation) and exported `isAutopilotWasmActive` + `stepFlightAutopilotBatch` from `public.ts`.
3. **Verification Suite ([`packages/sim/src/autopilot/wasm.test.ts`](../../packages/sim/src/autopilot/wasm.test.ts)):**
   - Validates binary size `<= 4,096 B`, `0` imports, static 1-page memory (`0` `memory.grow`), pure-JS base64 decode with `atob === undefined`, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, cold `WebAssembly === undefined` & throwing `WebAssembly.Module` fallbacks, mid-stream fallback toggling, `deltaPosS` bit-exact parity, `< 1e-14` accuracy vs `Math.atan2`/`Math.hypot`, **`0`-ULP (`Object.is`) bit-exact parity** across all 4 modes / seam wraps / O'Neill even & odd bands / NaN inputs / 200-craft chunked batches, and Rule-9 `10x` `measureBudget`.

## Measurements & Verification

- `autopilot-kernel.wasm`: **`3,753 B <= 4,096 B`**, `0` imports, `65,536 B` static linear memory
- `node packages/sim/src/autopilot/wasm/build.ts --check` -> PASS
- `pnpm exec biome check packages/sim/src/autopilot/` -> `7/7` files clean
- `pnpm --filter @arcward/sim exec tsc --noEmit` -> `0` errors
- `pnpm --filter @arcward/sim exec vitest run --project node src/autopilot/` -> `2/2` files, `10/10` tests PASS
  - `stepAutopilot`: **`0.512 us/step`** (`factor=1.00`, real budget `50 us/step`)
  - `128`-craft batch: **`wasm=29.98 us` vs `ts=52.76 us`** (**`1.76x`**, `factor=1.00`, real budget `250 us`)
- `pnpm --filter @arcward/sim exec vitest run --project node` -> `63/63` active test files (`507` tests) PASS
- `node tools/check/src/cli.ts` -> `17/17` repo checks PASS
- `pnpm --filter @arcward/web build` -> PASS (`1.11s`)
- `#8544` IP-clean diff check -> `0` hits
