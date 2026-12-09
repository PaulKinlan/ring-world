# Session Log — 2026-12-09 — `feat-check-test-hygiene-rule9-and-swgpu-gate`

- **Tool / Model:** Antigravity (`auto`), swarm worker `@render-post`
- **Issue Refs:** `Refs #2047, #2528, #2575, #2609`
- **Branch:** `origin/antigravity/feat-check-test-hygiene-rule9-and-swgpu-gate` (branched cleanly from `origin/main`)

## What I Did

1. **Added static test-hygiene repository gate (`tools/check/src/test-hygiene.ts`, wired into `tools/check/src/cli.ts`):**
   - **Gate 1 — No software WebGPU test skips (`#2528`/`#2575`):** Scans `*.browser.test.ts` across `apps/`, `packages/`, and `tools/` and rejects any `skip(` / `skipIf(` conditioned on `isSoftwareWebGpuAdapter`, `isSoftwareWebGpuAdapterInfo`, `tierForAdapter(...).software`, local boolean aliases/helpers, destructured tier fields, or logical/ternary short-circuits. Continues to allow gating hardware GPU timing assertions / `timestamp-query`, quality tiers, `warmupSkip`, and missing-adapter (`!adapter`) skips.
   - **Gate 2 — No relative wall-clock speedup-ratio assertions (`#2609` Rule 9):** Scans `*.test.ts` across `apps/`, `packages/`, and `tools/` and rejects `expect(<*speedup*>).toBeGreaterThan*`/`toBeLessThan*`, inline timing-ratio divisions (`expect(mTs.ms / mWasm.ms).toBeGreaterThan*`), derived ratio variables from `measureBudget(...)`, and paired WASM-vs-TS / cross-`measureBudget` timing comparisons (`expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs)`, `expect(wasmMs).toBeLessThan(tsMs)`). Continues to allow constant Rule-9 `10x` `measureBudget().normalisedMs` caps, `runnerFactor` scaling, byte-size assertions, WCAG contrast ratios, and `console.log`/`console.info` speedup diagnostics.
   - **Zero allowlist entries** across the live repository.

2. **Added unit & workspace integration tests (`tools/check/src/test-hygiene.test.ts`):**
   - Covers 9 positive Gate 1 violations, 8 positive Gate 2 violations, negative valid cases for both gates (`isSoftware ? 25 : 1.5`, `expect(bytes.byteLength).toBeGreaterThan(0)`, `runnerFactor`, WCAG contrast `ratio`, comments), a synthetic temp workspace test verifying non-test files are ignored, and a live repository scan asserting `[]`.

3. **Restored Rule-9 `tileGenMs` budget and cleaned post-`#2587` speedup assertions (`packages/worldgen/src/generators/`):**
   - Restored `packages/worldgen/src/generators/generators.test.ts` from the temporary pure-TS `150 ms` cap back to `BUDGETS.tileGenMs * 10` (`40 ms`, real budget `4 ms`), now backed by the `#2587` O'Neill WAT/WASM kernel (`oneill-habitat-v1 L0 tile: 0.35 ms`, `114x` headroom).
   - Removed the two flaky relative `expect(habSpeedup).toBeGreaterThanOrEqual(4)` / `expect(banSpeedup).toBeGreaterThanOrEqual(4)` assertions in `packages/worldgen/src/generators/wasm/wasm.test.ts` (which landed in `#2587` concurrently with `#2617`), retaining the Rule-9 `40 ms` `normalisedMs` caps and `console.log` speedup output so `checkTestHygiene` passes with `0` allowlist entries.

## Checks Run

- `pnpm exec biome check tools/check/src/ packages/worldgen/src/generators/ docs/log/2026-12-09-feat-check-test-hygiene-rule9-and-swgpu-gate.md`: PASS (`0` errors/warnings).
- `pnpm --filter @arcward/tool-check exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/tool-check test`: PASS (`10/10` files, `60/60` tests; `test-hygiene.test.ts` `6/6`, live repo scan `479 ms`).
- `node tools/check/src/cli.ts`: PASS (`16/16` repo checks incl. `test-hygiene`, `0` allowlist entries).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`: PASS (`5/5` files, `19/19` tests; `oneill-habitat-v1 L0 tile: 0.35 ms`, `oneill-banded-v1 L0 tile: 0.38 ms`, `oneill-wasm` `42.9x`/`41.6x`).
