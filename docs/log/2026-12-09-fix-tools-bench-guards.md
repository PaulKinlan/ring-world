# 2026-12-09: Harden `@arcward/tool-bench` args, compare, summary, discover & flash guards

Tool / model: `[antigravity gemini-4-neon]`

## Summary

Hardened five core utility modules in `tools/bench/src/` (`args.ts`, `compare.ts`, `summary.ts`, `discover.ts`, `flash.ts`) against nullish/malformed inputs, prototype-key collisions, non-finite formatting output, and unbounded grid allocations, without touching `runner.ts`, `server.ts`, `visual/**`, or `gpu-checks/**`:

1. **`tools/bench/src/args.ts`**:
   - Guarded nullish/non-array `argv`, skipped non-string tokens in both `--visual` forwarding and normal parsing, and required `typeof v === 'string'` in `takeValue()`.
2. **`tools/bench/src/compare.ts`**:
   - Guarded nullish/malformed `adapter` in `isSoftwareAdapter()` (previously `undefined` fields stringified to `"undefined"`, bypassing `!text` and misclassifying malformed adapters as hardware GPUs) and `formatAdapter()`.
   - Guarded nullish `current`, `baseline`, `scenes`, `threads`, `passes`, `errors`, `compare`, and `opts` across `compareReports()`, `formatTable()`, `formatMarkdownSummary()`, and `formatGpuCheckMarkdown()`.
   - Replaced prototype-unsafe `baseMap[metric]` / `opts.budgetsMs?.[metric]` indexing with `Object.hasOwn()` lookups so metric names like `'toString'` / `'constructor'` never resolve `Object.prototype` methods.
   - Guarded `fmtMs()`, `fmtDelta()`, `firstFrameMs`, and histogram `count` against `NaN`/`Infinity`.
3. **`tools/bench/src/summary.ts`**:
   - Fixed prototype-key collisions in `buildBenchSummary()` (`Object.hasOwn(metrics, metric)` and `Object.hasOwn(budgetsRecord, metric)` instead of truthy `metrics[metric]` / `opts.budgetsMs?.[metric]`) and used `Object.defineProperty()` in both `buildBenchSummary()` and `normalizeBaselineReport()` so `'__proto__'` keys define own enumerable properties instead of mutating prototypes.
   - Guarded nullish `opts`/`scenes`/`threads`/`passes`/`compare` and filtered non-finite `deltaP95Pct` entries in `formatDeltaHighlights()`.
4. **`tools/bench/src/discover.ts`**:
   - Guarded non-string/empty `dir`, `taskId`, and `repoRoot` in `listTsFiles()`, `loadGpuCheckSpec()`, and `readNeedsRealGpuSection()` so `null` cannot coerce to `"null"` and probe `docs/tasks/null.md`.
5. **`tools/bench/src/flash.ts`**:
   - Guarded nullish `frame`/`frame.data` and capped `cols * rows` (`MAX_FLASH_GRID_CELLS = 65_536`) in `summarizeRgbaFrameGrid()`.
   - Guarded nullish/non-array `frames`, nullish entries, explicit `null` `opts`, missing `cellLuminance`/`cellRedValues`, and extreme `atMs` span overflow (`-1e308..1e308`) in `analyzeFlashSequence()` and `analyzeRgbaFlashFrames()`.
   - Guarded nullish `report`/`scenes` and non-finite numeric fields in `formatFlashCheckTable()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/tool-bench typecheck`: PASS
- `pnpm exec biome check tools/bench/src/{args,compare,summary,discover,flash}{,.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-bench exec vitest run src/args.test.ts src/compare.test.ts src/summary.test.ts src/discover.test.ts src/flash.test.ts src/index.test.ts src/runner.test.ts`: **7/7 files, 44/44 tests PASS** (`477 ms`)
