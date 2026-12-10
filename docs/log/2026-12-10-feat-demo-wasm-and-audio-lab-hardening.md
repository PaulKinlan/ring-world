# 2026-12-10 — Harden Standalone `demos/wasm-and-audio-lab` Benchmarks, AudioContext Lifecycle & SVG Finite Guards (#129)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-demo-wasm-and-audio-lab-hardening`
**Scope:** Strictly `demos/wasm-and-audio-lab/{main,lab.test}.ts` + this log file (standalone Rule-6 demo; zero edits to `packages/`, `apps/`, `tools/`, prior logs, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Kernel inventory & benchmark guards (`demos/wasm-and-audio-lab/main.ts`):**
   - Guarded `filterKernels` and `summarizeKernels` against non-array lists, nullish entries, and non-finite/negative `bytes` (marking `allWithinBudget = false` cleanly).
   - Fixed `runWasmBenchmarks({ rounds: NaN })` bug (`Math.max(1, NaN) === NaN` causing zero iterations & `NaN` timings) by clamping finite integer `rounds` to `[1, 500]` and guarding nullish/array `opts` via `isPlainRecord` + `ownProp`.
2. **Audio preview controller lifecycle hardening (`createAudioPreviewController`):**
   - Guarded nullish/array `opts` (`safeOpts` + `ownProp`, zero raw `opts.` leaks) and isolated `onStateChange` callbacks in `try/catch`.
   - Guarded `stop()` when already `disposed` so disposed controllers cannot resurrect state or emit callbacks.
   - Added `closeCtxSafe` & promise `.catch(() => {})` on `ctx.resume()` / `ctx.close()` to prevent unhandled rejections, and closed newly constructed `AudioContext` instances if `createGain()`/`connect()` throws mid-init.
3. **NaN-safe SVG bar chart & clean DOM teardown (`renderBudgetChartSvg`, `mountWasmAudioLab`):**
   - Guarded `renderBudgetChartSvg` against non-array `entries` and non-finite/negative `k.bytes` (clamping bar heights so `NaN`/`Infinity` never leak into SVG attributes).
   - Guarded `mountWasmAudioLab` against nullish `doc`/`win`/`mountEl` (returning a safe no-op disposer), tracked all DOM button listeners for removal on idempotent `dispose()`, and blocked post-`dispose()` chart/benchmark updates.
4. **Regression tests (`demos/wasm-and-audio-lab/lab.test.ts`):**
   - Verified non-array kernel lists, `NaN` byte summaries & SVG bar rendering, `rounds: NaN` benchmarks, throwing `onStateChange`, `stop()` after `dispose()`, failed `AudioContext` init cleanup, nullish `mountWasmAudioLab`, and idempotent double-unmount.

## Verification

- `./node_modules/.bin/tsc --noEmit --strict --types node --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck demos/wasm-and-audio-lab/{main,lab.test}.ts`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `node --test demos/wasm-and-audio-lab/lab.test.ts`: **5/5 PASS (0 failed)**
