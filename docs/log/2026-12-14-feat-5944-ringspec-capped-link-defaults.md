# #5944 `[ringspec-capped-link-defaults]`: Shared closed-cylinder generator, light, and `lightSources` defaults

- **Issue:** #5944 (`Closes #5944`)
- **Task:** `docs/tasks/ringspec-capped-link-defaults.md` (Design 36, `2026-12-09-oneill-cylinder-first-version`)
- **Branch:** `antigravity/feat-5944-ringspec-capped-link-defaults`
- **Status:** In progress (Draft PR lock)

## #5945 Hardware Status

- Not measured yet (`cylinder-gpu-measure` #5945 requires real laptop-tier and hero-tier GPUs). `CYLINDER_GPU_BUDGETS_MS` numbers stay provisional and both cylinder flags stay off by default until #5945 lands.

## Plan

1. Extract shared cylinder rules into `packages/ringspec/src/cylinder.ts` (`cylinderGeneratorFor`, `cylinderDayClock`, `cylinderSourcesFor`, `cylinderLightSourcesFor`) and re-export from `packages/ringspec/src/index.ts`.
2. Apply capped-link defaults in `packages/ringspec/src/generate.ts` (`ends === 'caps'` only): strip-driven generator unless overridden, class built (`artificial`) light unless overridden, and `lightSources` from the strips while keeping open rings 100% unchanged.
3. Delegate `cylinderDayClock` / `cylinderSourcesFor` in `packages/render/src/sky/oneill.ts` to `@arcward/ringspec`.
4. Ensure explicit `?gen=ring-v1` / `?generator=ring-v1` on a capped link survives URL rewriting and reopen round-trips, update `docs/design/36-oneill-cylinders.md`, and add full round-trip + open-ring golden regression tests.
