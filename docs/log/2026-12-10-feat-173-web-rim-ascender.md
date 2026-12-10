# 2026-12-10 — `?flags=rim-ascender` Live Web Flag & Barometric/Sky-Track Bridge (`Refs #173` Mechanic #3 PR 3/3)

- **Author:** `[antigravity gemini-4-neon-high]` (`player-controller`)
- **Branch:** `antigravity/feat-173-web-rim-ascender` (base `origin/main` `f294ddefc`)
- **References:** `Refs #173` (Mechanic #3: Rim-Wall Vacuum Sky-Tracks & Spill-Mountain Ascenders; wires merged `@arcward/sim` `#4686` to merged `@arcward/ui` `#4693`)

## Summary of Changes

Strict `6`-file scope (`0` edits to `packages/core`, `packages/sim`, `packages/ui`, `flags/registry.ts`, `flag-hub/catalog.ts`, or `pnpm-lock.yaml`):

1. **[`apps/web/src/flags/rim-ascender.ts`](../../apps/web/src/flags/rim-ascender.ts)**
   - Lazy opt-in `?flags=rim-ascender` flag (`defaultEnabled` omitted, `configure` omitted, `0` bare-`/` bytes) dynamically importing `../rim-ascender/boot.ts` with pre- and post-await `stopped` guards, `obs.error`, and idempotent `stop()`.
2. **[`apps/web/src/rim-ascender/boot.ts`](../../apps/web/src/rim-ascender/boot.ts)**
   - Samples live altitude `h`, lateral rim coordinate `u`, speed, and active `RingSpec` from `app` at 10 Hz (up to 30 Hz during preview).
   - Evaluates barometric density and funicular climb via zero-alloc `evaluateRimAtmosphereInto` + `evaluateRimClimbInto` (`@arcward/sim`), caches `solveRimSkyTrackLaunch` by `(spec, rimSide, direction, speedBucket, altBucket)` for vacuum energy savings & drag reduction ratios, and steps 3-phase `climb` -> `vacuum-cruise` -> `reentry` previews via `createRimReentryStepState` + `stepRimReentry`.
   - Dispatches `RIM_ASCENDER_EVENT` to the dormant `@arcward/ui` `rim-ascender` panel, honoring `RIM_ASCENDER_READY_EVENT` replay (`#959`), `visibilitychange` rAF pause/resume, `onRingChange` reset, `> 500 m` teleport velocity reset, overflow-safe `ts0 = 1e308` / `s = 0` seam wrap, and idempotent `stop()` emitting `{ active: false, visible: false }`.
   - Adds two collision-free capture-phase hotkeys: **`Alt+Shift+'`** (`Quote`) to toggle panel visibility and **`Alt+Shift+\``** (`Backquote`) to trigger the 3-phase climb -> vacuum cruise -> controlled re-entry preview, guarded for wrong modifiers, repeat, `defaultPrevented`, IME `229`, editable / Shadow DOM `composedPath()`, open modals, and Clean View.
3. **[`apps/web/src/rim-ascender/rim-ascender.test.ts`](../../apps/web/src/rim-ascender/rim-ascender.test.ts)**
   - Deterministic Node unit tests covering lazy registration, pre-await cancellation, `s = 0` seam & `ts0 = 1e308` safety, `READY` replay, `+900 m` teleport velocity reset, `visibilitychange` pause, `onRingChange` reset, full 3-phase preview stepping through `stepRimReentry`, all hotkey guards, and Rule-9 `measureBudget`.
4. **[`apps/web/src/rim-ascender/rim-ascender.browser.test.ts`](../../apps/web/src/rim-ascender/rim-ascender.browser.test.ts)**
   - Chromium integration test mounting real `mountRimAscenderPanel` from `@arcward/ui`, verifying live activation, `Alt+Shift+'` hide/show, `Alt+Shift+\`` 3-phase preview updating the DOM into `Vacuum` cruise, and `stop()` returning the panel to dormant (`host.hidden === true`).
5. **[`README.md`](../../README.md)**
   - Regenerated via `pnpm --filter @arcward/web run flags:doc` (`250 flags, 46 on by default`).

## Verification & Measurements

### Off-GPU Pre-Flight (on `f294ddefc`)
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web lint` (`biome check .`): **`955` files clean, `0` warnings, `0` fixes**
- `pnpm --filter @arcward/web exec vitest run --project node src/rim-ascender/rim-ascender.test.ts --repeats 10`: **`5/5` tests passed across 10 repeats**
  - Rule-9 `measureBudget` (`sampleNow`, `400` iterations x `5` rounds): **`0.00062–0.00074 ms/call` normalised** (real budget `<= 0.05 ms/call`, 10x CI cap `0.50 ms/call`)
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: **`2/2` files (`7/7` tests) passed**
- `pnpm check --browser=none`: **PASS in `13 s`** (`17/17` repo checks; `@arcward/web` `lint`, `typecheck`, `build`, `test:node` **`265/265` files / `1510/1510` tests**)
- Hygiene & `#8544` IP audit: `0` banned APIs, `0` external IP terms, `MT_RC=0` vs `origin/main` (`f294ddefc`).

### Full `pnpm check` (GPU-Verified on Latest `origin/main` `4be004e8a`)
- Merged latest `origin/main` (`4be004e8a`) into `antigravity/feat-173-web-rim-ascender` -> merge commit `b8adeb8e3` (`0` `.ts` / `README.md` edits beyond Part-1 PASS `ab6de286f`).
- Targeted Chromium test (`vitest run --project chromium-isolated src/rim-ascender/rim-ascender.browser.test.ts`): **`1/1` file, `1/1` test passed in `8 ms`** (`4 ms` inside full suite).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached):
  - **`pnpm check passed on b8adeb8e3 in 41 s`**
  - `repo checks`: **`17/17` passed in `2.7 s`**
  - `typecheck, lint, Node tests, and build (affected)`: **passed in `7.6 s`** (`@arcward/web:lint` `955` files `0` warnings `0` fixes, `tsc --noEmit`, `@arcward/web:build` `2300` modules transformed, `@arcward/web:test:node` **`265 passed (265)` files / `1510 passed (1510)` tests**)
  - `browser tests (@arcward/web)`: **passed in `29.8 s`** (`chromium-isolated` **`93 passed (93)` files / `242 passed (242)` tests** incl. `src/rim-ascender/rim-ascender.browser.test.ts`; `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests**, pre-existing `skeleton-shared.browser.test.ts` copy-fallback skip).
