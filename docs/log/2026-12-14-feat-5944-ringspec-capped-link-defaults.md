# #5944 `[ringspec-capped-link-defaults]`: Shared closed-cylinder generator, light, and `lightSources` defaults

- **Issue:** #5944 (`Closes #5944`)
- **Task:** `docs/tasks/ringspec-capped-link-defaults.md` (Design 36, `2026-12-09-oneill-cylinder-first-version`)
- **Branch:** `antigravity/feat-5944-ringspec-capped-link-defaults`
- **Status:** Implemented, Stage 1 off-GPU check running

## #5945 Hardware Status

- Not measured yet (`cylinder-gpu-measure` #5945 requires real laptop-tier and hero-tier GPUs). `CYLINDER_GPU_BUDGETS_MS` numbers remain provisional and both cylinder flags stay off by default until #5945 lands.

## Changes

1. **`packages/ringspec/src/cylinder.ts` & `packages/ringspec/src/index.ts`**:
   - Added shared closed-cylinder rules: `cylinderGeneratorFor(bands)` (`'oneill-banded-v1'` when `bands >= 2`, else `'oneill-habitat-v1'`), `CylinderDayClock`, `cylinderDayClock(base)`, `cylinderSourcesFor(radiusM, clock, bands)`, and `cylinderLightSourcesFor(spec)` (returns `undefined` for open rings, else physical `sun-through-windows` or `axial-line` sources; odd strip counts read as pairs matching `windowBandPairCount`).
   - Re-exported the four helpers + `CylinderDayClock` additively from `packages/ringspec/src/index.ts`.
2. **`packages/ringspec/src/generate.ts`**:
   - For `ends === 'caps'` only: selects `cylinderGeneratorFor(bands)` unless `overrides.generator` is given, selects the class's built `'artificial'` light scheme unless `overrides.light` is given, and populates `spec.lightSources = cylinderLightSourcesFor(spec)`. Open rings (`ends !== 'caps'`) remain 100% bit-for-bit unchanged.
3. **`packages/render/src/sky/oneill.ts`**:
   - Delegated `cylinderDayClock` / `CylinderDayClock` and `cylinderSourcesFor` to `@arcward/ringspec` while keeping `oneill.ts`'s exports intact.
4. **`packages/address/src/address.ts`**:
   - Preserved explicit `generator=ring-v1` when `ends === 'caps'` in `parseAddress` and `formatAddress` so opening `/r/<name>?ends=caps&gen=ring-v1` (or `?generator=ring-v1`) rewrites and reopens with the original `ring-v1` selection and `ringKey`, while open-ring links continue omitting `ring-v1`.
5. **Docs & Tests**:
   - `docs/design/36-oneill-cylinders.md`: documented the shared capped-link defaults and explicit `ring-v1` link round-trip.
   - `packages/ringspec/src/cylinder.test.ts`: verified bare continuous/banded capped links, `cylinderPresets`, explicit `generator: 'ring-v1'` / `light: 'orbital'` overrides, `generate -> corrected -> regenerate` + `structuredClone` round-trips, and unchanged open-ring specs/goldens.
   - `packages/address/src/address.test.ts` & `apps/web/src/app.test.ts`: verified capped-link `ring-v1` URL formatting/parsing and full `startApp` open -> `replaceState` URL -> reopen round-trips for both `?ends=caps&bands=6` and `?ends=caps&gen=ring-v1`.
   - `packages/worldgen/src/features/experiences/golden.test.ts`: updated `solstice-drum-optb` digest (`094bd1f38d4c7ccd -> e1bda4ee97a75927`, identical 3 sites & kinds) for the new `artificial` light + `lightSources` defaults on capped specs without `light:` override (open-ring goldens unchanged).
   - `packages/address/src/golden/links-1-dev.json`: refreshed via `pnpm gen-release snapshot` — only the 3 closed-cylinder (`ends=caps`) golden link groups (`gehis-honlis`, `duslon-fosnus`, `dinfilve-telfar`) changed due to the added `spec.lightSources`; all open-ring golden links remain bit-for-bit unchanged.
   - `apps/web/vite.config.ts`: added `cylinder` to `MAIN_BOOT_SHELL_RE`'s `packages/ringspec/src/` file list alongside `generate.ts` so `packages/ringspec/src/cylinder.ts` stays in `boot-shell` (`preloads=10`, cold-boot bundle budget clean).

## Verification

- `pnpm exec biome check`: 37 files clean
- `@arcward/ringspec` (`test:node`): 5/5 files, 38/38 tests pass (incl. `golden.test.ts`, `workerd.test.ts`, `cylinder.test.ts`)
- `@arcward/address` (`test`): 7/7 files, 148/148 tests pass
- `@arcward/render` (`sky/oneill.test.ts`, `sky/cylinder-sources.test.ts`): 2/2 files, 25/25 tests pass
- `@arcward/worldgen` (`features/experiences/`): 2/2 files, 6/6 tests pass
- `@arcward/web` (`app.test.ts`, `oneill-cylinder/`): 3/3 files, 26/26 tests pass
