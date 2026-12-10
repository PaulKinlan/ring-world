# 2026-12-10 — Lazy `?flags=hydro-skimmer` River Hydro-Skimmer & Cascade Launch Web Bridge (`@arcward/web`, Refs #173)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-taa`)
- **Branch:** `antigravity/feat-173-web-hydro-skimmer`
- **Scope (`6` files):**
  - `apps/web/src/flags/hydro-skimmer.ts` (opt-in lazy dynamic import `import('../hydro-skimmer/boot.ts')`, `0` bare-`/` bytes/DOM/CPU)
  - `apps/web/src/hydro-skimmer/boot.ts`
  - `apps/web/src/hydro-skimmer/hydro-skimmer.test.ts`
  - `apps/web/src/hydro-skimmer/hydro-skimmer.browser.test.ts`
  - `README.md` (regenerated via `pnpm --filter @arcward/web run flags:doc`)
  - `docs/log/2026-12-10-feat-173-web-hydro-skimmer.md`
  (`0` edits to `packages/*`, `apps/web/src/options-drawer/`, `flags/registry.ts`, `flag-hub/catalog.ts`, or `pnpm-lock.yaml`.)

## What Changed

1. **Lazy opt-in flag (`apps/web/src/flags/hydro-skimmer.ts`):**
   - Registers `HYDRO_SKIMMER_FLAG = 'hydro-skimmer'` (`defaultEnabled` / `configure` omitted) using dynamic `import('../hydro-skimmer/boot.ts')` with pre-await and post-await `stopped` guards and `obs.error(err, { kind: 'flag.hydro-skimmer.load' })`.
2. **Live hydrofoil physics, cascade launch preview & optional audio cue bridge (`apps/web/src/hydro-skimmer/boot.ts`):**
   - Samples live position and velocity from `app.readLiveView()` / `app.readCurrentView()` at 10 Hz (`30 Hz` during preview) with overflow-safe `s = 0` seam / `ts0 = 1e308` deltas (`wrapHydroSkimmerAbsS`, `safeHydroSkimmerDeltaS`) and `> 500 m` teleport velocity resets.
   - Evaluates zero-allocation `evaluateHydroSkimmerInto` and caches `solveRiverSkimRun` summaries from `@arcward/sim`; dispatches `HYDRO_SKIMMER_EVENT` to the dormant `@arcward/ui` `hydro-skimmer` panel while honoring `HYDRO_SKIMMER_READY_EVENT` mount replay (`#959`), `visibilitychange` rAF pause/resume, `onRingChange` reset, and idempotent `stop()` emitting `{ active: false, visible: false }`.
   - Adds two verified listener-collision-free capture-phase hotkeys — `Alt+Shift+Home` (`Home`) toggle visibility and `Alt+Shift+/` (`Slash`) launch a live river-skim + rim-cascade glider handoff preview stepped via `createHydroSkimmerState` + `stepHydroSkimmer` — guarded against wrong modifiers, repeats, `defaultPrevented`, IME `229`, editable targets (including Shadow DOM `composedPath()`), open modals, and Clean View `.aw-clean` (`Alt+Shift+0` / `Digit0` is owned by World Lab in `packages/ui/src/panels/world-lab/panel.ts`).
   - Provides lazy `playHydroSkimmerAudioCue` using `@arcward/audio` `HydroSkimmerSynth` (`processBlock` in 128-frame chunks with click-free fade-in/out) strictly when a running `AudioContext` is active, tearing down all active `AudioBufferSourceNode`s cleanly on `stop()`.
3. **Tests & docs (`hydro-skimmer.{browser.,}test.ts`, `README.md`):**
   - Added `5` Node tests (lazy dormancy & mid-load cancel, `s = 0` / `ts0 = 1e308` / `-0` wrap, live lift / `> 500 m` teleport reset / `#959` replay / preview skim + cascade handoff / lazy `@arcward/audio` `HydroSkimmerSynth` cue + teardown / `visibilitychange` / `onRingChange` / double-`stop()`, full hotkey guards, and Rule-9 `measureBudget`) and `1` Chromium browser integration test mounting real `mountHydroSkimmerPanel` (`@arcward/ui`) with Rule-9 `measureBudget`.

## Verification

- **Off-GPU checks:**
  - `pnpm --filter @arcward/web run flags:doc`: updated `README.md` cleanly.
  - `biome check`: `955` files clean (`0` warnings, `0` fixes).
  - `vitest run --project node --repeats 10 src/hydro-skimmer/hydro-skimmer.test.ts`: `1/1` file, `5/5` tests x10 PASS in `385 ms` (`1.20 s`); Rule-9 node perf `raw=0.0009–0.0019ms norm=0.0009–0.0019ms` (`<= 0.05 ms` real budget, `< 0.50 ms` `10x` cap).
  - `bundle-diet.test.ts` (`3/3`) & `flags-doc.test.ts` (`4/4`): PASS.
  - `@arcward/web` `typecheck`: `0` errors; `node tools/check/src/cli.ts`: `17/17` repo checks PASS.
  - `pnpm check --browser=none --no-shared-browser`: executed after commit/rebase.
- **Chromium Browser & Full `pnpm check` (`[gpu-lock]`):**
  - Pending `[gpu-lock]` turn (`vitest run --project chromium-isolated src/hydro-skimmer/hydro-skimmer.browser.test.ts` + full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`, refreshing `README.md` `flags:doc` after merging latest `origin/main`).
