# 2026-12-13 · Fix `main-red` live WASM count floor in `tools/bench` (`#5730`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** `Closes #5730` (`main-red` introduced on `origin/main` `c810c6a2f` / PR `#5688`)
- **Branch:** `antigravity/fix-5730-lifecycle-wasm-floor`

## Root cause

`PR #5688` (`c810c6a2f`, Design 70 `JS_WINS_REVERT`) removed 6 dead/slow WASM kernels across `@arcward/noise` and `@arcward/sim`, reducing the live repository `.wasm` count from `172` to `166`. `tools/bench/src/auto-research/lifecycle.test.ts:282` still asserted `toBeGreaterThanOrEqual(170)`, breaking `@arcward/tool-bench#test:node` on `main`.

## Fix

- Updated `tools/bench/src/auto-research/lifecycle.test.ts:280-282` to assert `toBeGreaterThanOrEqual(100)` so live scanning still catches empty/broken scans without tripping on ongoing Design 70 dead-WASM removals.

## Verification

- Verified `pnpm --filter @arcward/tool-bench test:node` passes (`src/auto-research/lifecycle.test.ts` included) and `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` passes on final commit.
