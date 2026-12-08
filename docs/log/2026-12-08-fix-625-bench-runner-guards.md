# 2026-12-08 — Fix `tools/bench/src` screenshot race, video leak, and non-finite compare guards (`#625`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#625` (`bug(tool-bench): runGpuCheck screenshot races __arcwardShotReady, leaks partial .webm on error, and compareReports accepts non-finite metrics`)
Branch: `antigravity/fix-625-bench-runner-guards`
Scope: `tools/bench/src/{runner.ts,runner.test.ts,compare.ts,compare.test.ts}` and `docs/log/2026-12-08-fix-625-bench-runner-guards.md` (100% disjoint from `tools/bench/visual/**`).

## Root causes & fixes

1. **Screenshot `__arcwardShotReady` race (`tools/bench/src/runner.ts`):**
   - Added and exported `awaitShotReady(page, timeoutMs = 30_000)` calling `page.waitForFunction(() => Boolean(globalThis.__arcwardShotReady))` before `page.evaluate`, matching `runSceneInContext` and capture loops so cold Vite ES module transforms cannot race `domcontentloaded`.
   - Passed explicit `animations: 'disabled'` and `timeout: 60_000` to `page.screenshot(...)` in `runGpuCheck`.
   - Wrapped scene `BrowserContext` loops in `runBenchmarks` and `runGpuCheck` inside `try / finally { await ctx.close(); }`.
2. **Orphaned partial `.webm` on failed capture (`tools/bench/src/runner.ts`):**
   - Added and exported `runCaptureWithVideoCleanup(ctx, run, removeFile)` capturing the Playwright `video` handle up front, closing `page` and `ctx`, and unlinking any partial `.webm` file whenever `run()` throws before `video.path()` was previously read.
3. **Non-finite metric guard (`tools/bench/src/compare.ts`):**
   - Guarded `compareReports` to skip entries with non-finite or non-positive `count` or non-finite `p50`/`p95` so malformed baseline JSON never produces `NaN%` deltas in tables or markdown summaries.
4. **Regression tests:**
   - Added unit tests in `tools/bench/src/runner.test.ts` (`awaitShotReady` ordering + timeout propagation; `runCaptureWithVideoCleanup` error unlink + success preservation) and `tools/bench/src/compare.test.ts` (`NaN`/`Infinity`/`count <= 0` filtering).
   - Also filed separate unassigned `found` issue **#627** for `tools/surfaces/{ktx2,png}.ts` parser/validator bounds checks discovered in the same audit.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/tool-bench typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-bench lint`: PASS (`50` files, `0` issues)
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: PASS (**6/6** files, **28/28** tests in `1.81 s`)
