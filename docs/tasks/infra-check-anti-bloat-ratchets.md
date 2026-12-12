---
id: infra-check-anti-bloat-ratchets
title: "4 deterministic static anti-bloat ratchets on shared RepoSnapshot in tools/check"
milestone: M4
wave: 33
package: tools/check
owns:
  - tools/check/src/ratchets/**
  - tools/check/src/cli.ts
  - tools/check/src/cli.test.ts
depends_on: []
critical_path: false
size: M
design: [05-architecture.md, 08-performance-and-observability.md, 09-parallel-development.md]
---

## Goal

Make bundle creep, default-on flag sprawl, god-file growth, and orphaned render passes/exports structurally impossible before merge (umbrella `#5420`, Wave B). Implement 4 fast deterministic static ratchets inside `tools/check/src/ratchets/` running on the shared `RepoSnapshot` inside `tools/check/src/cli.ts` (`< 250 ms` combined overhead): (1) cold-boot bundle budget ceiling, (2) default-on flag count ceiling, (3) max source file LOC / god-file freeze, and (4) dead-pass / unused-export reachability scanner.

## Consumes

- `tools/check/src/snapshot.ts` (`withRepoSnapshot`, `getActiveRepoSnapshot`, `readSnapshotText`, `RepoSnapshot`)
- `tools/check/src/cli.ts` (`runAll`)
- `tools/check/src/workspace.ts` (`readWorkspace`, `listTs`)
- `apps/web/src/flags/*.ts`, `apps/web/src/skeleton/default-flags.ts`, `apps/web/src/skeleton/scenery-defaults.ts`
- `packages/render/src/*/pass.ts` and `apps/web/dist/index.html` (when present after build, or static entry-graph check when `dist/` is absent)

## Produces

- `tools/check/src/ratchets/bundle-budget.ts`:
  - `COLD_BOOT_BUDGET_BYTES` (explicit gzip ceilings for bare `/` initial HTML modulepreload graph + `onboarding-boot` chunk)
  - `checkBundleBudget(root: string): string[]` — checks emitted `apps/web/dist/index.html` modulepreload graph gzip total when `dist/` exists (skipping cleanly when running docs-only / pre-build `cli.ts`, with explicit `requireDist?: boolean` option for post-build gates)
- `tools/check/src/ratchets/default-flags-ceiling.ts`:
  - `MAX_DEFAULT_ON_FLAGS` — ratcheted ceiling matching current `origin/main` default-on flag count (derived by statically parsing `apps/web/src/flags/*.ts` `defaults:` / `defaultEnabled: true` + `RENDER_ONLY_DEFAULTS` + `SCENERY_DEFAULT_FLAGS`, so every demotion PR lowers the ceiling and prevents silent re-inflation)
  - `checkDefaultFlagsCeiling(root: string): string[]`
- `tools/check/src/ratchets/max-loc.ts`:
  - `MAX_SOURCE_LOC = 600` (blocks any NEW non-test source file under `apps/`, `packages/`, `tools/` exceeding `600` LOC)
  - `LEGACY_GOD_FILE_LOC_CAPS: Readonly<Record<string, number>>` — frozen per-file line-count caps for pre-existing `> 600` LOC files on `origin/main` so existing god files can only shrink, never grow
  - `checkMaxSourceLoc(root: string): string[]`
- `tools/check/src/ratchets/dead-code.ts`:
  - `LEGACY_UNREFERENCED_PASSES: ReadonlySet<string>` (if any exist on `origin/main`, strictly frozen)
  - `checkDeadPassesAndExports(root: string): string[]` — verifies every `packages/render/src/<feature>/pass.ts` is referenced by pass discovery/tests/flags (zero orphaned render passes) and flags unused non-public internal exports inside newly added modules without false positives on `src/index.ts`, `src/**/public.ts`, or Vite `import.meta.glob` targets (`flags/*.ts`, `pass.ts`)
- `tools/check/src/ratchets/index.ts` and `tools/check/src/ratchets/ratchets.test.ts`
- `tools/check/src/cli.ts` & `tools/check/src/cli.test.ts`:
  - Wires all 4 ratchets into `runAll(root)` inside `withRepoSnapshot` and verifies total repo-check runtime stays well within budget

## Steps

1. Measure current `origin/main` baselines before writing code:
   - Count current default-on flags across `apps/web/src/flags/*.ts`, `default-flags.ts`, and `scenery-defaults.ts`.
   - Measure non-test `.ts` files `> 600` LOC across `apps/`, `packages/`, `tools/` to generate exact `LEGACY_GOD_FILE_LOC_CAPS`.
   - Measure current `apps/web/dist/index.html` modulepreload gzip total after `pnpm --filter @arcward/web build`.
   - Scan `packages/render/src/*/pass.ts` reachability to confirm zero false positives.
2. Write unit tests first in `tools/check/src/ratchets/ratchets.test.ts` and `tools/check/src/cli.test.ts` using temporary fixture repos covering:
   - Cold-boot gzip over ceiling fails with exact per-chunk breakdown; under ceiling passes; missing `dist/` skips cleanly unless `requireDist: true`.
   - Adding a default-on flag over `MAX_DEFAULT_ON_FLAGS` fails with offending flag names; removing flags passes.
   - New `601`-LOC source file fails; existing allowlisted god file growing by `+1` line fails; shrinking passes; `*.test.ts` files are excluded.
   - Orphaned `packages/render/src/<ghost>/pass.ts` fails; wired pass passes; Vite `import.meta.glob` files (`src/flags/*.ts`) are never false-positived.
3. Implement the 4 ratchet modules under `tools/check/src/ratchets/`, reading exclusively through `getActiveRepoSnapshot()` / `readSnapshotText()` when available so zero redundant filesystem walks are added.
4. Wire `runRatchets(root)` into `tools/check/src/cli.ts` and update the pass summary line.
5. Run `pnpm --filter @arcward/tool-check test`, `node tools/check/src/cli.ts` (measuring runtime; budget `< 250 ms` added over baseline), and `pnpm check --strict`.

## Definition of done

- All 4 ratchets (`bundle-budget`, `default-flags-ceiling`, `max-loc`, `dead-code`) run on every `pnpm check` via `tools/check/src/cli.ts` on the shared `RepoSnapshot`.
- `origin/main` passes with `0` errors and `0` false positives; every legacy exception is strictly capped and frozen.
- Combined runtime of `node tools/check/src/cli.ts` remains `< 3 s` (added ratchet overhead `< 250 ms`; printed and logged).
- `tools/check/src/ratchets/ratchets.test.ts`, `tools/check/src/cli.test.ts`, and `pnpm check --strict` pass.
- Baseline ceilings, god-file counts, and timing measurements logged in `docs/log/YYYY-MM-DD-infra-check-anti-bloat-ratchets.md`.

## Out of scope

- Demoting existing flags (`#5374` Deep Sweep lowers `MAX_DEFAULT_ON_FLAGS` in its own PR once merged).
- Enforcing flag `stage` / `ownerIssue` metadata (`infra-flag-lifecycle-governance`, Wave 35).
- Live-edge HTTP header verification (`infra-live-edge-smoke-verifier`).
- Refactoring existing god files down below 600 LOC.
