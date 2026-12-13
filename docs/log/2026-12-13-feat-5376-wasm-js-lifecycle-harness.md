# Session Log: 2026-12-13 — Amortized WASM/JS Lifecycle, Memory Residency & "When to WASM" Decision Engine (`Refs #5376`)

- **Author:** `[antigravity hydrogen-l-tf-high (light)]`
- **Branch:** `antigravity/feat-5376-wasm-js-lifecycle-harness`
- **Issue:** `Refs #5376` (Wave 38 Foundation)
- **Strict File Scope:**
  - `tools/bench/src/auto-research/lifecycle.ts` (509 LOC <= 550 cap)
  - `tools/bench/src/auto-research/repo-wasm-scan.ts` (375 LOC <= 550 cap)
  - `tools/bench/src/auto-research/import-graph.ts` (244 LOC <= 550 cap)
  - `tools/bench/src/auto-research/lifecycle.test.ts` (379 LOC)
  - `tools/bench/src/auto-research/wat-vs-ts.ts` (546 LOC <= 550 cap)
  - `tools/bench/src/args.ts` (240 LOC)
  - `tools/bench/src/cli.ts` (328 LOC)
  - `docs/log/2026-12-13-feat-5376-wasm-js-lifecycle-harness.md`

## What Was Built

1. **Binary WebAssembly Section Inspector & Cold Profiler (`tools/bench/src/auto-research/lifecycle.ts`):**
   - Pure-TS WebAssembly v1 LEB128 section inspector (`inspectWasmBinary`) parsing magic/version, raw + gzip-9 bytes (`node:zlib`), memory initial/max `64 KiB` pages (both section 5 and imported memories in section 2), imports/exports, function count, code section bytes, custom sections, and active/passive data segment payload bytes.
   - Real V8 cold startup profiler (`profileWasmColdCost`) timing base64 decode, `new WebAssembly.Module(bytes)`, and `new WebAssembly.Instance(mod, ...)` via `process.hrtime.bigint()`.
   - JS module size & parse+compile profiler (`profileJsModuleLifecycle`) timing V8 `new vm.Script(...)` compile cost alongside raw & gzip-9 byte sizes.
   - Amortized break-even math (`computeWasmBreakEven`):
     - `coldOverheadMs = max(0, decodeMs + compileMs + instantiateMs - jsColdOffsetMs) * workerScale` (scaling by `threadFanOut` where compiled per worker)
     - `breakEvenCalls = savedMsPerCall > 0 ? ceil(coldOverheadMs / savedMsPerCall) : Infinity`
     - `amortizedNetMs = sessionCalls * savedMsPerCall - coldOverheadMs`

2. **Static Importer Graph, Thread-Realm & Residency Scanner (`tools/bench/src/auto-research/repo-wasm-scan.ts` + `import-graph.ts`):**
   - Symbol-aware ESM static/re-export/dynamic/`import.meta.glob` tracer skipping asset-URL imports (`?worker&url`, `?url`, `?raw`) and comments outside string literals.
   - Classifies every checked-in `.wasm` module by:
     - `residencyClass`: `'eager-boot-resident' | 'lazy-resident' | 'ephemeral' | 'demo-only'`
     - `threadRealms` & `threadFanOut` across `main`, `worldgen` (`× 4` pool workers), `sim`, `render`, `audio-worklet`, and `collector`
     - `estimatedResidentRamBytes = initialPages * 65536 * threadFanOut`

3. **Upgraded "When to WASM" Decision Engine (`tools/bench/src/auto-research/wat-vs-ts.ts`):**
   - Adds lifecycle/amortization inputs (`decodeMs`, `compileMs`, `instantiateMs`, `jsColdOffsetMs`, `sessionCalls`, `threadFanOut`, `compiledPerWorker`, `initialMemoryPages`, `residencyClass`, `requiresDeterministicZeroUlp`) cleanly while preserving full backward compatibility.
   - Emits `'WAT_RECOMMENDED' | 'WAT_CONSOLIDATE_SHARED_MODULE' | 'ALGO_TS_FIRST' | 'SKIP'`, retaining deterministic `0-ULP` cross-engine math as an explicit non-speed validity constraint.

4. **CLI Integration (`pnpm --filter @arcward/tool-bench run bench -- --lifecycle [--json]`):**
   - Prints a Markdown residency + WAT-vs-TS decision report or clean parseable JSON (`--json`, optionally `--out <file>`).

## Live Repository Audit Results (`pnpm -s --filter @arcward/tool-bench run bench -- --lifecycle --json`)

- **Total `.wasm` modules scanned:** `175` (`175/175` valid, `175/175` paired `bytes*.ts` matched and JS-compiled)
- **Total raw / gzip-9 WASM size:** `515,708 B` (`503.6 KiB`) / `280,425 B` (`273.9 KiB`)
- **Estimated resident WASM linear memory across worker fan-out:** `125,829,120 B` (`120.00 MiB`, led by `carve-kernel.wasm` at `96` initial pages × `8x` fan-out = `49,152 KiB`)
- **Aggregate V8 cold decode+compile+instantiate latency across threads:** `11.765 ms`
- **Residency breakdown:** `eager-boot-resident: 44`, `lazy-resident: 128`, `ephemeral: 0`, `demo-only: 3`
- **Thread-realm reachability:** `main: 104`, `worldgen: 35`, `sim: 45`, `render: 54`, `audio-worklet: 38`, `collector: 59`
- **Canonical matrix decisions:** `11` evaluated (`WAT_RECOMMENDED`, `WAT_CONSOLIDATE_SHARED_MODULE`, `ALGO_TS_FIRST`, `SKIP`)

## Verification

- `pnpm --filter @arcward/tool-bench run test:node`: `17` files passed, `99` tests passed (including `src/auto-research/lifecycle.test.ts` `8/8` tests).
- `pnpm --filter @arcward/tool-bench exec biome check`: `0` errors, `0` warnings.
- Pending final verification: `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` after merging latest `origin/main` (will update below with exact commit SHA and check output).
