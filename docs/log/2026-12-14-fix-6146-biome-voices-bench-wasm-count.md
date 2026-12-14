# 2026-12-14 — Update `biome-voices.bench.ts` WASM discovery registry for `soundscape-kernel.wasm` (`#6146`)

- **Issue:** `#6146` (`Closes #6146`)
- **Contributor:** `[antigravity gemini-flash-next (render-trees)]`
- **Branch:** `antigravity/fix-6146-biome-voices-bench-wasm-count`

## Root Cause

`PR #6093` added `packages/audio/src/soundscape/wasm/soundscape-kernel.wasm` for `SoundscapeVoice`, bringing the total number of unique `.wasm` kernels discovered under `packages/audio/src/**` from `16` to `17`.
`packages/audio/src/biome-voices.bench.ts` still asserted `expect(discovered).toHaveLength(16)` and only registered `38` voice entries (`16` unique `.wasm` paths), causing `pnpm --filter @arcward/tool-bench run bench:logic` to fail on `biome-voices.bench.ts` (`31/32` suites green).

## Changes

- **`packages/audio/src/biome-voices.bench.ts`:**
  - Imported `emptySoundscapeParams`, `SoundscapeParams`, `SoundscapeVoice`, and `setSoundscapeVoiceWasmDisabledForTest`.
  - Registered `'soundscape/voice'` (`wasmRelPath: 'soundscape/wasm/soundscape-kernel.wasm'`, `residencyClass: 'per-voice'`, `inCoreSuite: true`, toggling `setSoundscapeVoiceWasmDisabledForTest`) in `ALL_VOICES`, restoring 100% filesystem `.wasm` discovery parity (`17/17` unique `.wasm` kernels across `39` voices).
  - Updated `expect(discovered).toHaveLength(17)`, `expect(rows).toHaveLength(39)`, and header/summary descriptions (`39` voices).

## Verification

- `pnpm --filter @arcward/audio exec biome check --write src/biome-voices.bench.ts`: `1` file checked, `0` warnings/errors.
- `pnpm --filter @arcward/audio run typecheck`: passed (`0` errors).
- `pnpm --filter @arcward/audio run test:node`: `102/102` test files, `603/603` tests passed in `17.43 s`.
- `pnpm --filter @arcward/tool-bench run bench:logic -- --filter biome-voices`: `1/1` passed (`50` tasks, `25` pairs).
- `pnpm --filter @arcward/tool-bench run bench:logic`: **`32/32` suites passed (`512` tasks, `159` pairs)** cleanly on `e360f9de0`.
- `soundscape/voice` (`128f @ 48 kHz`): Pure TS `104.00 us` (`3.90%`) vs WASM `20.72 us` (`0.78%`), `5.02x` speedup, `1/1` bounded memory page, cold `0.029 ms` (`WAT_KEEP`); 39-voice summary: `pureTS_sum=2430.3 us` (`91.1%`), `wasm_sum=285.7 us` (`10.7%`), `unbounded=0`, `eagerDecode=0`.
