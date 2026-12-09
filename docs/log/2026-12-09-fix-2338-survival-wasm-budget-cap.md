# 2026-12-09 — Fix `#2338`: widen Rule-9 10x CI ceiling in `survival/wasm/wasm.test.ts`

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** `#2338`
- **Branch:** `antigravity/fix-2338-survival-wasm-budget-cap`

## Root Cause

`packages/sim/src/survival/wasm/wasm.test.ts:386` asserted `expect(horWasm.normalisedMs).toBeLessThan(2.5)` for `10 x 1,000 = 10,000` horizon ticks (and `2.0 ms` for `10 x 512` batch ticks). Under shared GitHub Actions runners (`turbo --concurrency=3`), `horWasm.normalisedMs` hit `2.61–3.94 ms` (`#2137`, `#2315`), flaking unrelated PRs.

## Fix

- Widened the Rule-9 10x ceilings to `10.0 ms` (`1.0 ms` real budget * 10x for `10x1000` horizon) and `5.0 ms` (`0.50 ms` real budget * 10x for `10x512` batch) per `AGENTS.md` Rule 9 and `#2338`, keeping all bit-exact parity assertions and printed timing logs intact.

## Verification

- `pnpm --filter @arcward/sim exec vitest run --project node src/survival/wasm/wasm.test.ts`: PASS
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS
- `pnpm exec biome check packages/sim/src/survival/wasm/wasm.test.ts`: PASS
- `node tools/check/src/cli.ts`: PASS
