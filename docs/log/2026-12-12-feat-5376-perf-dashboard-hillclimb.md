# 2026-12-12 — `feat-5376`: Performance Dashboard, WAT/WASM Decision Harness & Auto-Research Hill-Climbing Loop

- **Issue:** #5376 (`Refs #5376, Refs #5374`)
- **Branch:** `antigravity/feat-5376-perf-dashboard-hillclimb`
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)

## Summary

Implemented Slice 1 of Arcward's long-term continuous performance engineering engine (`#5376`, Track B):

1. **Design Doc ([`docs/design/64-perf-dashboard-and-hill-climbing.md`](../design/64-perf-dashboard-and-hill-climbing.md)) & Index ([`docs/design/README.md`](../design/README.md)):**
   - Defined hardware-tiered budgets (`mobile`, `laptop`, `desktop`, `retina`) aligned with `FRAME_BUDGET_MS` / `SCOREBOARD_PASS_BUDGETS_MS`.
   - Documented the objective WAT/WASM vs JS/TS decision rubric (`WAT_RECOMMENDED` / `ALGO_TS_FIRST` / `SKIP`) and shipped kernel matrix.
   - Documented the Karpathy-style Auto-Research Hill-Climbing loop (`Profile -> Check Ledger -> Hypothesize -> Parity Gate -> BAAB/ABBAABBA Statistical Gate -> Keep or Auto-Revert -> Append JSONL Ledger`) and the Phase 2+ next-gen WebGPU research track.
2. **WAT/WASM vs JS/TS Decision Harness ([`tools/bench/src/auto-research/wat-vs-ts.ts`](../../tools/bench/src/auto-research/wat-vs-ts.ts)):**
   - Layer-8 dependency-free (`node:*` only) scanner (`scanRepoWasmKernels`) inspecting all checked-in `.wasm` + sibling `.wat` files for `<= 4,096 B` cap compliance, `WebAssembly.validate`, and external WASM imports.
   - Objective ROI classifier (`classifyWatVsTsCandidate`), interleaved pair benchmark helper (`benchmarkWatVsTsPair`), canonical matrix (`CANONICAL_WAT_VS_TS_MATRIX`), and Markdown report formatter.
3. **Auto-Research Hill-Climbing Gate & Ledger ([`tools/bench/src/auto-research/hillclimb.ts`](../../tools/bench/src/auto-research/hillclimb.ts)):**
   - Interleaved `BAAB`/`ABBA`/`ABBAABBA` schedule builder (`buildInterleavedSchedule`), quartile/IQR/CV summary (`summarizeSamples`), statistical gate with optional DVFS paired-reference normalization and guardrail checks (`evaluateHillClimbGate`), experiment runner (`runHillClimbExperiment`), and append-only JSONL dead-end ledger (`appendLedgerEntry`, `readLedger`, `hasTriedHypothesis`, `summarizeLedger`).
4. **Self-Contained Performance Dashboard ([`tools/bench/src/auto-research/dashboard.ts`](../../tools/bench/src/auto-research/dashboard.ts)):**
   - Offline-safe static HTML + inline SVG dashboard generator (`renderPerfDashboardHtml`, `buildPerfDashboardSnapshot`, `writePerfDashboardHtml`) with interactive hardware-tier switcher and ledger filter built strictly via `createElement` / `createElementNS` / `textContent` (`0` unsafe HTML DOM sinks, `<script>` JSON escaping).
5. **Unit Tests ([`tools/bench/src/auto-research/auto-research.test.ts`](../../tools/bench/src/auto-research/auto-research.test.ts)):**
   - Verified `BAAB`/`ABBA`/`ABBAABBA` schedules, `keep` vs `revert-neutral`/`revert-regression`/`revert-parity`/`revert-guardrail`, DVFS reference normalization, JSONL ledger persistence & dead-end deduplication, live repo `.wasm` binary scan (`0` sync cap violations across checked-in kernels), ROI classification, and HTML/SVG dashboard generation & XSS escaping.

## Verification

- `pnpm --filter @arcward/tool-bench exec vitest run --passWithNoTests --exclude visual/visual.test.ts`
- `TURBO_FORCE=true pnpm check --strict`
