# 2026-12-09 — Harden `@arcward/tool-trace` argument, preset, filename & CDP teardown guards

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/fix-tools-trace-guards`

## What changed

1. **`tools/trace/src/args.ts`**:
   - Guarded nullish `argv`/`env` and treated blank `ARCWARD_BASE` / `ARCWARD_CHROMIUM` as unset defaults.
   - Bounded `--seconds` to `(0, 86_400]` (preventing `seconds * 1000` overflow to `Infinity` in `page.waitForTimeout`), rejected blank `--base`, and guarded non-string inputs in `targetUrl()` / `slugFor()`.
2. **`tools/trace/src/presets.ts`**:
   - Hardened `isPreset()` with `typeof s === 'string' && Object.hasOwn(PRESETS, s)` and guarded nullish `base` / non-string `spec` in `withCategories()`.
3. **`tools/trace/src/record.ts`**:
   - Validated `isPreset(args?.preset)` in `tracingParams()` (preventing prototype-key lookups like `'toString'` from crashing).
   - Guarded invalid `Date` and sanitized path-traversal characters (`..`, `/`) in `slug`/`ext` inside `traceFileName()`.
   - Guarded nullish `IO.read` responses in `readStream()`.
   - Isolated `cdp.off` and `browser.off` in `watchTracingComplete().dispose()` and isolated `complete?.dispose()` from `browser?.close()` in `recordTrace()` `finally` so teardown throws never leak a headless/headed Chrome process.
   - Guarded non-finite `bytes`/`recordedS`/`categories` in `howToOpen()`.
4. **Tests (`args.test.ts`, `presets.test.ts`, `record.test.ts`)**:
   - Added unit regression coverage for every guard.

## Verification

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/tool-trace typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/tool-trace exec biome check src/`: PASS (`9` files, `0` issues)
- `pnpm --filter @arcward/tool-trace test`: PASS (`4/4` files, `28/28` tests, `13.10 s`, including live headless Chromium tracing)
