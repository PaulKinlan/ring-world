# Log: chore(web,repo) prune dead runtime modules & move `@arcward/testkit` to `devDependencies` (#6319)

- **Branch:** `antigravity/chore-6319-prune-dead-modules-testkit-devdep` (from `origin/main@0299f09bf`)
- **Issue:** `#6319` (`#5374` Deep Sweep code-pruning audit)
- **Role:** `[antigravity m4-bundle]`

## Goal

1. Remove dead / zero-caller runtime modules in `apps/web/src/` (`~1,510 LOC` + 4 orphaned test suites) and empty `apps/web/src/stubs/` directory, keeping active `apps/web/src/hud/z-ladder.ts` and `HUD z-index ladder` regression checks intact.
2. Move test-only `@arcward/testkit` out of production `dependencies` into `devDependencies` across the 9 workspace manifests (`apps/web`, `packages/{audio,input,obs,render,sim,transport,ui,worldgen}`).

## Progress & Measurements

_(To be recorded after pruning, lockfile sync if needed, and checks.)_
