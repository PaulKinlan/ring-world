# Log — Fix `#5532`: `flag-lifecycle` Nested Helper Modules (`tools/check`)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high (light)]`
- **Issue:** Closes `#5532`
- **Branch:** `antigravity/fix-5532-flag-lifecycle-nested` (from `origin/main` `f85fb7527`)

## Problem

Runtime feature-flag discovery (`apps/web/src/skeleton/flags.ts` / `import.meta.glob('./*.ts')`) only discovers immediate `apps/web/src/flags/*.ts` files. `checkFlagLifecycle` in `tools/check/src/flag-lifecycle.ts` walked `apps/web/src/flags` recursively via `snap.listTs(flagsDir)` / `listTs(flagsDir)`, falsely requiring lifecycle `stage` metadata on nested helper modules under `apps/web/src/flags/*/` (such as `apps/web/src/flags/ui-onboarding-and-privacy/mount.ts`).

## Changes

- [tools/check/src/flag-lifecycle.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-light-f5e08088/tools/check/src/flag-lifecycle.ts): Normalized `absRoot = resolve(root)` / `flagsDir = join(absRoot, 'apps/web/src/flags')` and filtered discovered TypeScript files to immediate children (`dirname(file) === flagsDir`) before metadata validation and `seenFiles` tracking (in both `RepoSnapshot` and standalone filesystem paths).
- [tools/check/src/flag-lifecycle.test.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-light-f5e08088/tools/check/src/flag-lifecycle.test.ts): Updated `makeTempFlagsRoot` to support subdirectories and added a unit test verifying nested helper modules under `apps/web/src/flags/*/` are ignored in both filesystem and `withRepoSnapshot` modes, including ensuring nested files sharing a legacy name do not satisfy top-level `LEGACY_UNSTAGED_FLAGS`.

## Verification

- `pnpm exec biome check --write tools/check/src/flag-lifecycle.ts tools/check/src/flag-lifecycle.test.ts`: passed (`2` files checked).
- `pnpm --filter @arcward/tool-check exec vitest run src/flag-lifecycle.test.ts`: `1/1` file, `4/4` tests passed in `262 ms`.
