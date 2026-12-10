# 2026-12-10 — `test-hygiene` Gate 3: lazy flag `.apply(` must await `vi.dynamicImportSettled()`

- **Agent:** `[antigravity opus-5.5-high]` (`render-taa`; switched off `gemini-4-neon-high` at 18% quota)
- **Branch:** `antigravity/feat-check-dynamic-import-teardown-guard`
- **Brief:** `#11670` (coordinator). Option (A) picked in `#11677` after the audit in `#11674`.

## Why

Twice today (`#4662` `audio-flags-safety.test.ts`, `#4723` `core-graduation-w6.test.ts`) a Vitest Node test called a lazy feature flag's `.apply(...)`. The flag starts a dynamic `import(...)`, the test file finished before that import settled, and Vitest raised `EnvironmentTeardownError` in a *later* test file under parallel Turbo load. That kind of failure shows up far from its cause and is slow to diagnose.

## Audit (before the change)

Scanned every non-browser `apps/web/src/**/*.test.ts`:

| | files |
| --- | --- |
| call a flag's `.apply(` / `.apply?.(` | 58 |
| …and never reference `dynamicImportSettled` | 53 |
| …and the applied flag module issues a dynamic `import()` (the `#4723` hazard) | **52** |
| …of those, with no wait mechanism at all (`vi.waitFor`, `await import(`, `await Promise.resolve`) | 12 |

The one file in the 53 that is not a hazard is `flags/overview-plants.test.ts`: `flags/overview-plants.ts` is synchronous (no `import()`), and the gate correctly ignores it.

The 12 with no wait at all: `contextual-hud`, `controls-guide`, `eclipse-watch`, `mcp-connect`, and `flags/{a11y-settings,field-journal,physical-artifacts,signal-cairns,system-space,ui-survey-callouts,worldgen-notable-features}`. The other 40 most likely settle in practice, but nothing guarantees it: an `await Promise.resolve()` does not wait for a module load to finish.

## What changed

1. **`tools/check/src/test-hygiene.ts`: new Gate 3** (`checkDynamicImportTeardownInSource`, plus exported helpers `collectImportedWebFlagModules` and `flagSourceHasDynamicImport`).
   - Scope: `apps/web/src/**/*.test.ts`, excluding `*.browser.test.ts`.
   - It reports a file only when all of these are true:
     1. The file imports (statically or with `import('…')`) a direct `apps/web/src/flags/<name>.ts` module, through a relative specifier.
     2. That flag module's own code contains a dynamic `import(`. Comments and strings are stripped first, so a commented-out `import(` doesn't count.
     3. The test's code calls `.apply(`, `?.apply(` or `.apply?.(`.
     4. The test's code (with comments stripped) never references `dynamicImportSettled`. A mention that only appears in a comment, such as a TODO, does not satisfy the gate.
   - The error names the lazy flag files, cites `#4662`/`#4723`, and gives the one-line fix.
   - There is no allowlist. The existing `passes cleanly across the live repository with zero allowlist entries` test now covers Gate 3 too.
   - `checkTestHygiene` caches the dynamic-import verdict for each flag module, so each flag file is read once per run.
2. **`tools/check/src/test-hygiene.test.ts`:** 4 new tests (10 total in the file):
   - **5 bad samples:** a feature-dir default import, a sibling `./lazy.ts`, an aliased `for (const flagObj of [...])` loop, a dynamic `import('../flags/lazy.ts')`, and a settle call that appears only in a comment.
   - **6 good samples:** a settled `afterEach`, a synchronous flag, a `.browser.test.ts`, a non-web package, a flag imported only for its constant (with `apply` only in a comment), and `Math.max.apply` with no flag import.
   - **Resolver/detector unit test:** nested `flags/x/y.ts`, `*.test.ts`, packages and `import type` are excluded, and an `import(` inside a comment or string is not counted.
   - **Synthetic workspace integration test:** exactly 1 error, for the unsettled test only.
3. **52 `apps/web/src/**/*.test.ts` files:** one mechanical top-level hook per file, the same pattern `#4725` used:
   ```ts
   // Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
   afterEach(async () => {
     await vi.dynamicImportSettled();
   });
   ```
   - The hook goes directly after each file's import block. It runs after every test, so no test body changed.
   - `afterEach` and `vi` were added to each file's existing `vitest` import where missing (46 files needed `afterEach`, 23 needed `vi`).
   - `biome check --write` then sorted the specifiers.
   - `vi.dynamicImportSettled()` waits on Vitest's own safe timers (`getSafeTimers()`), so the 4 files that call `vi.useFakeTimers()` (`echo-stones/boot`, `flags/audio-{ambience,soundscape,stings}`) cannot hang on it.

## Verification

- Detector dry run on the live repo before the fix: **52** errors, exactly the audited set (0 extra, 0 missed). After the fix: **0**.
- All 52 edited files, `vitest --project node`: **`52/52` files, `241/241` tests** pass.
- `tools/check`:
  - `vitest run --repeats 10 src/test-hygiene.test.ts`: `10/10` tests ×11 pass.
  - Full suite: `11/11` files, `85/85` tests.
  - `tsc` clean; `biome` clean.
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks pass (incl. `test-hygiene`).
- `pnpm check --browser=none --no-shared-browser` on `d297db109` (latest `origin/main` merged in): **`pnpm check passed on d297db109 in 14 s`**: `17/17` repo checks; `@arcward/tool-check:test:node` `11/11` / `85/85`; `@arcward/web:test:node` `268/268` / `1,527/1,527`; build passes.
  - The first run on the same SHA failed `1` of `1,527` `@arcward/web` Node tests while other agents' checks were loading the host. I had filtered that run's output, so I can't name the test. A standalone `vitest --project node` re-run (`268/268`, `1,527/1,527`) and the `pnpm check` re-run above both passed with no code changes. The `52` files this change touches all passed on their own as well (`52/52`, `241/241`). If it recurs and turns out to be a teardown error, Gate 3 is the mechanism meant to catch it at check time.
- Full `pnpm check` (Chromium-only slot, `pnpm install --frozen-lockfile --prefer-offline`, latest `origin/main` `76d00c838` already merged): **`pnpm check passed on caf134066 in 42 s`**. That covers `17/17` repo checks plus the affected Node/lint/typecheck/build tasks (cached from the uncached `d297db109` run on identical code). `@arcward/web:test:browser` ran uncached: `chromium-isolated` **`94/94` files / `243/243` tests**, and the copy config **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** (the existing `skeleton-shared` skip), in `36.8 s`.
