---
id: infra-flag-lifecycle-governance
title: "Enforce feature-flag lifecycle stage, ownerIssue, and reviewBy metadata in apps/web and tools/check"
milestone: M4
wave: 35
package: apps/web
owns:
  - apps/web/src/skeleton/flag-lifecycle.ts
  - apps/web/src/skeleton/flag-lifecycle.test.ts
  - apps/web/src/skeleton/flags.ts
  - tools/check/src/flag-lifecycle.ts
  - tools/check/src/flag-lifecycle.test.ts
  - tools/check/src/cli.ts
depends_on: [infra-check-anti-bloat-ratchets]
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md, 09-parallel-development.md]
---

## Goal

Prevent indefinite feature-flag sprawl by giving single-source flag files explicit lifecycle metadata enforced automatically by `tools/check` (umbrella `#5422`, Wave D). Define canonical `FlagLifecycleStage = 'experimental' | 'opt-in' | 'core' | 'deprecated'` plus optional `ownerIssue` and `reviewBy` fields on `FeatureFlag` (`apps/web/src/skeleton/flags.ts` + `apps/web/src/skeleton/flag-lifecycle.ts`), and add a fast static check (`tools/check/src/flag-lifecycle.ts`, wired into `tools/check/src/cli.ts`) that validates lifecycle consistency across all `apps/web/src/flags/*.ts` files while freezing legacy unannotated flags so every new flag must declare its lifecycle stage cleanly.

## Consumes

- `apps/web/src/skeleton/flags.ts` (`FeatureFlag`, `allFlags`, `import.meta.glob(['../flags/*.ts', '!../flags/*.test.ts'], ...)`)
- `apps/web/src/skeleton/default-flags.ts` (`DEFAULT_GROUP_POLICY`, `RENDER_ONLY_DEFAULTS`)
- `tools/check/src/snapshot.ts` (`getActiveRepoSnapshot`, `readSnapshotText`)
- `tools/check/src/cli.ts` (`runAll`)

## Produces

- `apps/web/src/skeleton/flag-lifecycle.ts` & `apps/web/src/skeleton/flag-lifecycle.test.ts` (placed in `src/skeleton/` rather than `src/flags/` so `src/flags/*.ts` remains strictly `export default FeatureFlag`-only for all `import.meta.glob(..., { import: 'default' })` callers and Rolldown builds):
  - `FLAG_LIFECYCLE_STAGES = ['experimental', 'opt-in', 'core', 'deprecated'] as const`
  - `FlagLifecycleStage = (typeof FLAG_LIFECYCLE_STAGES)[number]`
  - `FlagLifecycleMeta`: `{ readonly stage: FlagLifecycleStage; readonly ownerIssue?: number; readonly reviewBy?: string }` (`reviewBy` formatted as `YYYY-MM-DD`)
  - `validateFlagLifecycle(flag: Pick<FeatureFlag, 'name' | 'defaults' | 'defaultEnabled' | 'stage' | 'ownerIssue' | 'reviewBy'>): string[]` — checks stage validity, requires `ownerIssue` (positive safe integer) on `'experimental'` and `'deprecated'` flags, forbids `'deprecated'` or `'experimental'` flags from being `defaultEnabled: true` or having `defaults`, and validates ISO date syntax on `reviewBy`
  - `inferLegacyStage(flag: Pick<FeatureFlag, 'defaults' | 'defaultEnabled'>): FlagLifecycleStage` — returns `'core'` when default-on else `'opt-in'`
- `apps/web/src/skeleton/flags.ts`:
  - Adds optional `readonly stage?: FlagLifecycleStage`, `readonly ownerIssue?: number`, and `readonly reviewBy?: string` fields to `FeatureFlag`
  - Preserves `apps/web/src/flags/` as strictly flag-module-only so `allFlags()` and sibling `import.meta.glob` callers require no special-case exclusions
- `tools/check/src/flag-lifecycle.ts` & `tools/check/src/flag-lifecycle.test.ts`:
  - `LEGACY_UNSTAGED_FLAGS: ReadonlySet<string>` — frozen snapshot of pre-existing `apps/web/src/flags/*.ts` files on `origin/main` that lack an explicit `stage` field yet (so legacy flags are not churned in one giant PR, while ANY newly added flag file MUST declare `stage`)
  - `checkFlagLifecycle(root: string): string[]` — runs on `RepoSnapshot` inside `tools/check/src/cli.ts` (`< 30 ms`), enforcing:
    1. Every new flag file outside `LEGACY_UNSTAGED_FLAGS` declares a valid `stage: 'experimental' | 'opt-in' | 'core' | 'deprecated'`.
    2. Any flag declaring `stage: 'experimental'` or `'deprecated'` declares a positive integer `ownerIssue` and is NOT default-on (`defaultEnabled: true` or `defaults:`).
    3. Any flag declaring `reviewBy` uses valid `YYYY-MM-DD` syntax.
    4. Zero stale entries in `LEGACY_UNSTAGED_FLAGS` if a listed flag file was deleted (optional prune hint / check).
- `tools/check/src/cli.ts`:
  - Wires `checkFlagLifecycle(root)` into `runAll(root)` inside `withRepoSnapshot`

## Steps

1. Inspect `apps/web/src/skeleton/flags.ts` line 100 (`import.meta.glob`) and confirm every existing flag file under `apps/web/src/flags/` to build the frozen `LEGACY_UNSTAGED_FLAGS` set accurately.
2. Write unit tests first in `apps/web/src/skeleton/flag-lifecycle.test.ts` and `tools/check/src/flag-lifecycle.test.ts` covering:
   - `allFlags()` in `apps/web/src/skeleton/flags.ts` still succeeds cleanly with `apps/web/src/skeleton/flag-lifecycle.ts` present.
   - Valid `'experimental'` (with `ownerIssue`), `'opt-in'`, `'core'` (with `defaults` or `defaultEnabled`), and `'deprecated'` (with `ownerIssue`, not default-on) flags pass.
   - Invalid stage string, `'experimental'` / `'deprecated'` missing `ownerIssue`, `'deprecated'` with `defaultEnabled: true`, invalid `reviewBy: '2026-99-99'`, and brand-new unannotated flag file outside `LEGACY_UNSTAGED_FLAGS` all fail with clear file-path errors.
3. Implement `apps/web/src/skeleton/flag-lifecycle.ts` and update `apps/web/src/skeleton/flags.ts` (adding the optional `stage`, `ownerIssue`, and `reviewBy` fields).
4. Implement `tools/check/src/flag-lifecycle.ts` using `getActiveRepoSnapshot()` / `readSnapshotText()` and wire it into `tools/check/src/cli.ts`.
5. Run `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/tool-check test`, `node tools/check/src/cli.ts`, and `pnpm check --strict`.

## Definition of done

- `FeatureFlag` supports `stage`, `ownerIssue`, and `reviewBy`; `allFlags()` keeps `apps/web/src/flags/*.ts` strictly flag-only and passes all existing flag tests.
- `checkFlagLifecycle` runs in `tools/check/src/cli.ts` (`< 30 ms` on shared `RepoSnapshot`), passes on `origin/main`, and blocks any new unannotated flag or default-on `experimental`/`deprecated` flag.
- `apps/web/src/skeleton/flag-lifecycle.test.ts`, `tools/check/src/flag-lifecycle.test.ts`, and `pnpm check --strict` pass.
- Legacy count and runtime logged in `docs/log/YYYY-MM-DD-infra-flag-lifecycle-governance.md`.

## Out of scope

- Retroactively annotating all 174 existing flag files under `apps/web/src/flags/` in this PR (individual feature PRs and pruning sweeps migrate flags off `LEGACY_UNSTAGED_FLAGS` incrementally).
- Default-on flag count ceiling ratchet (`infra-check-anti-bloat-ratchets`).
- Flag Hub UI badges for deprecated flags (follow-up UI polish if desired).
