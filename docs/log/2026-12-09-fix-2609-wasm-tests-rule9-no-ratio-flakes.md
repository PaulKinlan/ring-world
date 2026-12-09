# 2026-12-09 — `fix-2609-wasm-tests-rule9-no-ratio-flakes`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-2609-wasm-tests-rule9-no-ratio-flakes` (from `origin/main` `7c04e07a`)
- **Closes:** `#2609`

## Problem & Fix

Shared GitHub Actions runners exhibit noisy wall-clock variance, causing relative WASM-vs-TS speedup-ratio assertions (`expect(*Speedup).toBeGreaterThan*`, `expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs)`) to flake unrelated PRs in `packages` CI (violating `AGENTS.md` Rule 9).

Removed every relative wall-clock speedup-ratio assertion across all 6 WASM test files on `origin/main`, preserving the printed `console.info` / `console.log` timing + ratio diagnostics and keeping each file's Rule-9 `10x` upper-bound `measureBudget` (`normalisedMs`) ceiling with its real-budget comment:

1. `packages/sim/src/craft/wasm/live.test.ts` (removed `fcSpeedup`, `shSpeedup`, `hsSpeedup`, `wvSpeedup` assertions; kept `0.15 ms/tick` `10x` cap).
2. `packages/render/src/ambient/wasm/horizon.test.ts` (removed `speedup > 1.3`; kept `50 ms` `10x` cap).
3. `packages/sim/src/weather-terminator/wasm/wasm.test.ts` (removed `singleSpeedup >= 2` and `batchSpeedup >= 2`; kept `4.0 ms` and `5.0 ms` `10x` caps).
4. `packages/worldgen/src/context/wasm/wasm.test.ts` (removed `ctxSpeedup > 1.1` and `provSpeedup > 1.1`; kept `5.0 ms` `10x` caps).
5. `packages/worldgen/src/life/wasm/wasm.test.ts` (removed `speedup >= 2.0`; kept `0.8 ms` `10x` cap).
6. `packages/audio/src/music/wasm.test.ts` (removed `mWasm.normalisedMs < mTs.normalisedMs`; kept `80.0 ms` `10x` caps).

Zero production code, `packages/core`, lockfile, or workflow edits.

## Verification

- All 6 targeted Vitest suites (`@arcward/sim`, `@arcward/render`, `@arcward/worldgen`, `@arcward/audio`), `biome check`, and `node tools/check/src/cli.ts` pass cleanly after the final edit.
