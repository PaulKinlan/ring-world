---
id: infra-check-affected-tests-and-cache
title: "Affected-file Vitest targeting and opt-in shared host Turbo cache in pnpm check"
milestone: M4
wave: 33
package: tools/check
owns:
  - tools/check/src/run-check.ts
  - tools/check/src/run-check.test.ts
  - tools/check/src/affected-tests.ts
  - tools/check/src/affected-tests.test.ts
depends_on: []
critical_path: true
size: M
design: [08-performance-and-observability.md, 09-parallel-development.md]
---

## Goal

Speed up local and multi-agent `pnpm check` iteration 4–6× on leaf feature branches without weakening merge safety (umbrella `#5420`, Wave B). When a branch only touches leaf modules inside `@arcward/web` or `@arcward/render` (no root configs, no shared contracts, no `vitest*.config.*`, and not `--all`), run targeted Vitest `--changed <base>` plus a curated core smoke suite instead of every browser test file (~10–15 s vs ~63 s), and wire opt-in `ARCWARD_TURBO_CACHE_DIR` support so concurrent git worktrees can share one host Turbo cache directory instead of duplicating multi-GB `.turbo/cache` trees.

## Consumes

- `tools/check/src/run-check.ts` (`findBase`, `isRootInputChanged`, `changedPackageDirs`, `changedBrowserPackageDirs`, `resolveChangedBrowserNames`, `ROOT_INPUTS`, `ROOT_INPUT_PREFIXES`, `main`)
- `tools/check/src/check-slots.ts` (`acquireCheckSlot`, `resolveCheckConcurrency`, `resolveCheckSlots`)
- `tools/check/src/receipt.ts` (`writeCheckReceipt`, `readGitState`, `RECEIPT_VERSION`)
- `apps/web/package.json` and `packages/render/package.json` (`test:browser` / `vitest` scripts)

## Produces

- `tools/check/src/affected-tests.ts`:
  - `CORE_BROWSER_SMOKE_FILES: Readonly<Record<string, readonly string[]>>` — curated mandatory smoke browser tests for `@arcward/web` (e.g. cold-boot / skeleton / mobile sanity) and `@arcward/render` (core renderer sanity) that always run alongside affected files
  - `SHARED_FULL_SUITE_PATTERNS: Readonly<Record<string, readonly RegExp[]>>` — shared entrypoints (`vitest*.config.*`, `vite.config.ts`, `src/skeleton/**`, `src/app.ts`, `src/core/**`, `src/pass-registry*`, `src/index.ts`) whose modification forces a full-package browser test run
  - `planAffectedBrowserTests(opts: { pkgName: string; pkgDir: string; changedFiles: readonly string[]; base: string; all: boolean; rootChanged: boolean; repoRoot?: string }): AffectedBrowserPlan` returning `{ mode: 'full' | 'targeted'; reason: string; vitestArgs: string[]; smokeFiles: string[] }`
  - `resolveSharedTurboCacheArgs(env: NodeJS.ProcessEnv): { args: string[]; cacheDir?: string }` honoring `ARCWARD_TURBO_CACHE_DIR` (validating absolute/non-control-char path and passing `--cache-dir=<dir>` to Turbo)
- `tools/check/src/affected-tests.test.ts`:
  - Unit tests covering leaf-change targeting, shared-file fallback to full suite, `--all` and `rootChanged` fallback to full suite, multi-package edits, missing smoke-file resilience, and `ARCWARD_TURBO_CACHE_DIR` validation/sanitization
- `tools/check/src/run-check.ts`:
  - Integrates `resolveSharedTurboCacheArgs(process.env)` into both Phase 2a and Phase 2b Turbo invocations
  - Integrates `planAffectedBrowserTests` into Phase 2b (`test:browser`) for leaf changes in `@arcward/web` and `@arcward/render` (bypassing Turbo for targeted runs via `pnpm --filter <pkg> exec vitest run ... --changed <base>` plus smoke files while keeping `--concurrency=1` serialization and shared Playwright Chromium `ARCWARD_BROWSER_WS_ENDPOINT`, and falling back to full Turbo `test:browser` when `mode === 'full'` or `--full-tests` is passed)
  - Preserves exact receipt format in `.git/arcward-check-receipt.json` and prints clear target/full decision summary lines

## Steps

1. Inspect `apps/web/package.json`, `apps/web/vitest.browser.config.ts`, `packages/render/package.json`, and `packages/render/vitest.browser.config.ts` to identify exact Vitest browser invocation flags and verify which existing `*.browser.test.ts` files form the minimal fast core smoke set (`< 5 s` each).
2. Write unit tests first in `tools/check/src/affected-tests.test.ts` and extend `tools/check/src/run-check.test.ts` covering:
   - Leaf module edit in `apps/web/src/<feature>/` -> `mode: 'targeted'` with `--changed <base>` + `@arcward/web` smoke files.
   - Core/shared edit (`apps/web/src/skeleton/wire.ts`, `apps/web/vite.config.ts`, `packages/core/**`, `turbo.json`, or `--all` / `--full-tests`) -> `mode: 'full'`.
   - Asset edit (`assets/models/**` or `assets/surfaces/**`) -> `mode: 'full'` for affected render/web packages.
   - `ARCWARD_TURBO_CACHE_DIR` valid path -> `--cache-dir=<resolved>`; empty/unset -> `[]`; control-char or relative traversal -> ignored with warning or explicit error.
3. Implement `tools/check/src/affected-tests.ts` cleanly with zero new external dependencies.
4. Wire `planAffectedBrowserTests` and `resolveSharedTurboCacheArgs` into `tools/check/src/run-check.ts`, ensuring Phase 2a slot release before Phase 2b (`#5389`) and shared Chromium server reuse remain intact.
5. Verify against a real leaf-module edit in `apps/web` vs `--all` and record measured wall-clock time savings (`targeted` vs `full`) in `docs/log/YYYY-MM-DD-infra-check-affected-tests-and-cache.md`.
6. Run `pnpm --filter @arcward/tool-check test` and `pnpm check --strict`.

## Definition of done

- Leaf edits in `@arcward/web` or `@arcward/render` execute targeted Vitest `--changed <base>` + core smoke browser tests in `< 20 s` (down from `~63 s`), while root/shared/config changes and `--all` / `--full-tests` always run full suites.
- Setting `ARCWARD_TURBO_CACHE_DIR` passes `--cache-dir=<dir>` to Turbo calls cleanly across worktrees without breaking default behavior when unset.
- `tools/check/src/affected-tests.test.ts`, `tools/check/src/run-check.test.ts`, and `pnpm check --strict` pass.
- Measured before/after timings recorded in `docs/log/`.

## Out of scope

- Moving `assets/` out of `turbo.json` `globalDependencies` (`infra-turbo-scoped-asset-inputs`).
- Adding static anti-bloat ratchets (`infra-check-anti-bloat-ratchets`).
- Changing Playwright/Chromium launch options or CI workflow YAML files.
