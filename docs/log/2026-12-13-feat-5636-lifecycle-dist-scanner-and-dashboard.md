# Session Log: WASM/JS Lifecycle `dist/` Scanner, Fixed-Width SIMD Inspector & Unified Scorecard (#5636)

**Date:** 2026-12-13  
**Issue:** `#5636` (`bench-wasm-js-lifecycle-harness`, Slice 2 of 2)  
**Branch:** `antigravity/feat-5636-lifecycle-dist-scanner-and-dashboard`

## Summary of Changes

Completed Slice 2 of `#5636` (`docs/tasks/bench-wasm-js-lifecycle-harness.md` and `docs/design/70-llm-wasm-decision-framework.md`) across `@arcward/tool-bench`:

1. **Pure-TS Code-Section SIMD & `memory.grow` Inspector (`tools/bench/src/auto-research/wasm-simd.ts`)**
   - Added `inspectWasmCodeCapabilities(bytes)` scanning WASM Code section (id `10`) to distinguish `none | scalar | fixed-width-v128`, detect forbidden Relaxed SIMD opcodes (`0xfd 0x100..0x114`), and detect dynamic `memory.grow` (`0x40`) instructions.
2. **Production `dist/` JS Parse & SHA-256 WASM Duplication Scanner (`tools/bench/src/auto-research/dist-scanner.ts`)**
   - Added `scanBuiltDistWasmDuplication` and `formatDistAuditMarkdown` scanning `dist/assets/*.js` for total raw/gzip JS bytes, V8 `vm.Script` parse latency (`jsDistParseMs`), SHA-256 base64 WASM blob duplication across worker/shared chunks (`wasmDistDuplicationFactor`), and wasted base64 bytes.
   - Updated `prepareSourceForVmScript` in `tools/bench/src/auto-research/lifecycle.ts` so both multi-line TypeScript sources and minified ESM production chunks parse cleanly in `vm.Script`.
3. **Desktop/Mobile Residency, `ramToCodeRatio`, and `N_amortize` Integration (`repo-wasm-scan.ts`, `wat-vs-ts.ts`)**
   - Extended `RepoWasmLifecycleReport` and `WatVsTsDecision` with `sha256`, `unboundedMemory`, `simdTier`, `relaxedSimdOpcodes`, `mobileThreadFanOut`, `estimatedMobileResidentRamBytes`, `ramToCodeRatio`, `savedMsPerMiBResident`, and `distAudit` / `distOccurrences`.
4. **Unified Lifecycle & Residency Dashboard Panel (`tools/bench/src/auto-research/dashboard-lifecycle.ts`, `dashboard.ts`)**
   - Extracted client DOM builders and HTML panel into `dashboard-lifecycle.ts` (keeping `dashboard.ts` at 597 LOC `<= 600`), rendering `0 Relaxed SIMD violations`, `Fixed-width v128` count, Desktop vs Mobile RAM MiB, Cold Compile + `dist/` JS parse latency, `dist/` duplication factor, per-module table, and `N_amortize` in the WAT/WASM table using safe `el()` / `clearNode()` DOM construction only.
5. **Backward-Compatible Perf Ledger Extension & CLI Flags (`ledger/schema.ts`, `ledger/index.ts`, `args.ts`, `cli.ts`, `index.ts`)**
   - Added optional `PerfLedgerLifecycleSummary` (`lifecycle`) validation on `PerfLedgerEntry` (`v: 1`) preserving legacy entries.
   - Added `--dist <dir>` and `--cold-runs <n>` flags to `--lifecycle` and exported public lifecycle, dist-scanner, SIMD, dashboard, and ledger APIs in `tools/bench/src/index.ts`.
6. **Unit Tests**
   - Added `tools/bench/src/auto-research/dist-scanner.test.ts` and expanded `lifecycle.test.ts`, `auto-research.test.ts`, and `ledger.test.ts`.

## Live Repository Measurement (`pnpm --filter @arcward/web build` + `--lifecycle`)

Measured via `scanRepoWasmLifecycle({ samples: 3 })` against built `apps/web/dist`:

| Metric | Measured Value |
| --- | --- |
| Total `.wasm` modules (`byResidency`) | `175` (`44` eager-boot-resident, `128` lazy-resident, `0` ephemeral, `3` demo-only) |
| Total raw / gzip WASM bytes | `515,708 B` / `280,425 B` |
| Desktop vs Mobile estimated linear RAM | `120.00 MiB` / `93.00 MiB` |
| Total cold startup (`decode + compile + inst` * fan-out) | `9.02 ms` |
| Unbounded linear memory (`maxPages === null`) | `93` modules |
| SIMD tier breakdown | `8` Fixed-Width `v128`, `0` Relaxed SIMD violations |
| `apps/web/dist` JS chunks (`raw / gzip`) | `1,071` chunks (`20,782,782 B` / `7,815,927 B`) |
| `apps/web/dist` V8 JS parse latency (`jsDistParseMs`) | `8.06 ms` |
| Embedded WASM blobs in `dist/` | `517` total blobs across `160` unique SHA-256 hashes (`357` duplicated extra blobs, `1,556,804 B` wasted base64) |
| Bundler `wasmDistDuplicationFactor` | `3.23x` (top offenders `fist-of-god-kernel.wasm`, `karst-towers-kernel.wasm`, `braided-delta-kernel.wasm` at `8x` across worker chunks) |

## Verification

- `pnpm --filter @arcward/tool-bench exec biome check --write src/`: passed (`53` files checked).
- `pnpm --filter @arcward/tool-bench test:node`: `18/18` test files passed (`103/103` tests).
- Full repo `--strict` check (including Chromium browser suites) recorded on PR `#5719` (`Closes #5636`).
