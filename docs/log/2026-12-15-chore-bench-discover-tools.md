# 2026-12-15 — Discover `tools/**/*.bench.ts` & emit `LogicBenchReport` from `sculpt.bench.ts` (`#6598`)

- **Issue:** `#6598` (`Refs #5376`, `found,perf,size-S`)
- **PR:** `#6599`
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/chore-bench-discover-tools` (base `origin/main@6bcbb2d28`)

## Why

1. `tools/bench/src/logic/discover.ts` scanned only `WORKSPACE_GROUPS = ['packages', 'apps']`, so `tools/models/src/sculpt/sculpt.bench.ts` was invisible to `pnpm --filter @arcward/tool-bench run bench:logic`.
2. `tools/models/src/sculpt/sculpt.bench.ts` printed custom `[sculpt.bench] ... TS=...ms WASM=...ms` lines instead of standard `@arcward/perfkit` `LogicBenchReport` JSON (`LOGIC_BENCH_JSON:{...}`), so `parseSuiteStdout` extracted `0` tasks and no automated variant parity checks ran.
3. In `tools/bench/src/logic/runner.ts`, `node-script` outcomes hardcoded `parityFailures: 0` instead of counting `stdoutTasks.filter((t) => !t.parityOk).length`.

## Changes

- **`tools/bench/src/logic/discover.ts`** (`173` LOC): added `'tools'` to `WORKSPACE_GROUPS` (`['packages', 'apps', 'tools']`) and updated the `discoverLogicSuites` docstring.
- **`tools/bench/src/logic/runner.ts`** (`295` LOC): counted `!t.parityOk` tasks from `node-script` stdout into `parityFailures` and folded `parityFailures === 0` into `ok` (with error detail when non-zero); updated `runLogicBenchmarks` docstring.
- **`tools/bench/src/logic/logic.test.ts`** (`572` LOC):
  - Asserts `discoverLogicSuites(REPO_ROOT)` discovers `tools/models/src/sculpt/sculpt.bench.ts` (`packageId: 'tools/models'`, `packageName: '@arcward/tool-models'`, `runnerKind: 'node-script'`) and `--filter sculpt` matches it.
  - Adds synthetic workspace test verifying `tools/*` discovery ignores `*.bench.browser.ts`.
  - Adds synthetic CLI test verifying `node-script` `LOGIC_BENCH_JSON` with `parityOk: false` reports `ok: false`, `parityFailures: 1`, and exits `1`.
- **`tools/models/src/sculpt/sculpt.bench.ts`** (`283` LOC):
  - Migrated all 4 paired benchmarks (`catmull-clark 2x`, `loop 2x`, `taubin 12x`, `sdf-surface-nets 64^3`) to `@arcward/perfkit`'s `defineLogicBench` + `runLogicBench` (ABBA schedule, `max-abs-diff: 1e-4` parity checks matching `sculpt.test.ts`, exact `wireBytesGz` + `linearMemPages` lifecycle metadata, end-to-end `meshSdfSurfaceNets(..., useWasm: false)` vs `useWasm: true`).
  - Emits one `LOGIC_BENCH_JSON:${JSON.stringify(report)}` line per benchmark while preserving `SculptBenchSummary` (plus `reports`), `runSculptBench()`, human-readable `[sculpt.bench]` summary lines, and the `>= 5x` WASM SDF speedup CLI gate.

## Measurements

`pnpm --filter @arcward/tool-bench run bench:logic -- --filter sculpt` (`1/1` suite passed, `0` parity failures, `8` tasks, `4` A/B pairs):

| Benchmark | `pure-ts` p50 | `wasm-v128-simd` p50 | Speedup | IQR overlap | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| `sculpt/sdf-surface-nets 64^3 (35-op)` | `103.40 ms` | `12.27 ms` | **`8.43×`** | no | **`WASM_WINS`** |
| `sculpt/taubin 12x (5181 verts)` | `1.67 ms` | `677.17 us` | **`2.47×`** | no | **`WASM_WINS`** |
| `sculpt/catmull-clark 2x (294 faces)` | `2.12 ms` | `2.11 ms` | `1.00×` | yes | `TIE_OVERLAP` |
| `sculpt/loop 2x (588 tris)` | `1.97 ms` | `1.95 ms` | `1.01×` | yes | `TIE_OVERLAP` |

## Verification

- `tools/bench/package.json` defines `test:browser` (`vitest run visual/visual.test.ts`), so Stage 1 runs `pnpm check --strict --browser=none` (`0` Chromium) and Stage 2 waits for `[chromium-slot]` before running full `pnpm check --strict`.
- Exact-head check receipts are posted on PR `#6599`.
