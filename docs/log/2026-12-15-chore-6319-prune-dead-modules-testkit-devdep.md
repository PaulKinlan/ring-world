# Log: chore(web,repo) prune dead runtime modules & move `@arcward/testkit` to `devDependencies` (#6319)

- **Branch:** `antigravity/chore-6319-prune-dead-modules-testkit-devdep` (from `origin/main@0299f09bf`)
- **Issue:** `#6319` (`#5374` Deep Sweep code-pruning audit)
- **Role:** `[antigravity m4-bundle]`

## Changes (`-2,785` lines removed across dead modules, orphaned tests, and manifests)

1. **Deleted zero-caller runtime modules & orphaned test suites (`apps/web/src/`):**
   - `apps/web/src/hud/progressive-a11y.ts` (`390` LOC) + `apps/web/src/hud/progressive-a11y.test.ts` (`163` LOC)
   - `apps/web/src/hud/view-transition.ts` (`343` LOC) + `apps/web/src/hud/view-transition.test.ts` (`234` LOC)
   - `apps/web/src/hud/launcher-dock.ts` (`303` LOC) + `apps/web/src/hud/launcher-dock.test.ts` (`153` LOC)
   - `apps/web/src/skeleton/hud-layering.browser.test.ts`: pruned dead `HUD launcher dock` assertions (`-315` lines), preserving active `apps/web/src/hud/z-ladder.ts` and all `HUD z-index ladder` checks
   - `apps/web/src/fauna/fauna-models.ts` (`464` LOC) + `apps/web/src/fauna/fauna-models.test.ts` (`357` LOC)
   - `apps/web/src/stubs/README.md` (`10` LOC; empty retired-stubs directory)
2. **Moved `@arcward/testkit` from `dependencies` -> `devDependencies` across 9 manifests + offline lockfile sync:**
   - `apps/web/package.json`
   - `packages/{audio,input,obs,render,sim,transport,ui,worldgen}/package.json`
   - `pnpm-lock.yaml`: synced via `CI=true pnpm install --offline --lockfile-only --no-frozen-lockfile` (`27` insertions / `27` deletions, moving only the 9 `@arcward/testkit` edges from `dependencies` to `devDependencies`), then verified `CI=true pnpm install --offline --frozen-lockfile`.

## Checks

- Stage 1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: running on final commit
