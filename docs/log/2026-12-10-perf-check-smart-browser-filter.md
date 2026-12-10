# 2026-12-10: Smart `pnpm check` browser filtering & concurrent shared Chromium pre-warm

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-sky`)
- **Branch:** `antigravity/perf-check-smart-browser-filter`
- **Task:** Dev-flow DX speedup (`tools/check/src/run-check.ts`, following `#11884` audit & `#11886` greenlight)

## Problem

1. Under the default `--browser=changed` mode, `tools/check/src/run-check.ts` populated `changedBrowserSet` directly from `changedPackageDirs(files)`. Editing only a Node-only unit test (`*.test.ts`) or package-local documentation (`*.md`/`*.txt`) inside `@arcward/web`, `@arcward/render`, or `@arcward/ui` still triggered that package's entire `38–73 s` Chromium `test:browser` suite even though zero browser code or browser specs changed.
2. When browser tests were needed (`willRunBrowser === true`), `startSharedBrowserServer()` did not launch until after Phase 2a (`mainRes`: `typecheck`, `lint`, `test:node`, `build`) finished, adding a serial Chromium server startup delay before Phase 2b.

## Change (`tools/check/src/run-check.ts`)

1. **Smart `--browser=changed` package filtering (`changedBrowserPackageDirs`, `resolveChangedBrowserNames`):**
   - Keeps `changedPackageDirs` unchanged so Phase 2a (`typecheck`, `lint`, `test:node`, `build`) continues running on every changed package.
   - Ignores package-local `*.md`/`*.txt` docs and non-browser `*.test.*`/`*.spec.*` files unless that test file (exact relative path or extension-stripped stem) is actually referenced by a `*.browser.test.*`/`*.browser.spec.*`, `vitest*.config.*` (excluding wildcard globs such as `nodeInclude: ['src/**/*.test.ts']`), or non-test source file in the same package (`collectBrowserImportedFiles`, reusing `stripNonImportCode` from `tools/check/src/imports.ts`).
   - Preserves `--browser=all`, `--all`, `--browser=none`, `assets/models/`, `assets/surfaces/`, and root-input invalidation behaviour.
2. **Concurrent shared Chromium server pre-warm:**
   - Starts `startSharedBrowserServer()` asynchronously right before Phase 2a (`mainRes`) whenever `willRunBrowser && !noSharedBrowser` is true (preserving strict `#4620` `--concurrency=1` serialization between `mainRes` and `browserRes`).
   - Buffers any fallback skip notice cleanly until Phase 2b so stdout never interleaves with Phase 2a logs, and tracks a `cancelled` flag + `cleanupSharedBrowser()` in both `SIGINT`/`SIGTERM` handlers and `finally` so `mainRes` failures or interruptions never leak Chromium server processes.

## Tests (`tools/check/src/run-check.test.ts`)

Added 4 unit/integration tests covering:
- Node-only `*.test.ts` and package `.md`/`.txt` edits skipped by `changedBrowserPackageDirs` / `resolveChangedBrowserNames` while `changedPackageDirs` preserves Phase 2a checks, and `*.browser.test.ts` / runtime edits still trigger browser tests.
- Static + dynamic `import(...)` and `vitest*.config.ts` `setupFiles` references to a `*.test.ts` file still keep `test:browser` enabled, while comment-only mentions and `nodeInclude` globs do not.
- Live repo checks verifying `assets/models/` + `assets/surfaces/` still trigger `@arcward/render` & `@arcward/web`, real Node-only tests (`apps/web/src/flags/clean-view-coverage.test.ts`, `packages/render/src/shadows/cascade-part.test.ts`) scan in `~0.31 s` and skip browser suites, and `*.browser.test.ts` triggers `@arcward/render`.
- Ordering check verifying `sharedBrowserPromise = startSharedBrowserServer()` starts before `mainRes` with `cleanupSharedBrowser()` in `finally` (keeping `#4620` checks green).

## Verification

- `pnpm --filter @arcward/tool-check lint`: `52` files clean (`biome check .`)
- `pnpm --filter @arcward/tool-check typecheck`: clean (`tsc --noEmit`)
- `vitest run --repeats 10 src/run-check.test.ts`: `1/1` file, `4/4` tests × 10 repeats passed
- `pnpm --filter @arcward/tool-check test`: `14/14` files, `104/104` tests passed
- Live measurement (`resolveChangedBrowserNames` on `apps/web/src/flags/clean-view-coverage.test.ts` + `packages/render/src/shadows/cascade-part.test.ts`): `[]` (`313.3 ms` vs `38–73 s` avoided Chromium execution)
- Full `pnpm check` recorded on final commit SHA.
