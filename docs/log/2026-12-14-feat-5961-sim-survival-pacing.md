# 2026-12-14 — `sim-survival-pacing` (`#5961`)

- **Task:** `#5961` (`docs/tasks/sim-survival-pacing.md`, Wave 48 M5, `packages/sim`)
- **Branch:** `antigravity/feat-5961-sim-survival-pacing` (from `origin/main` `1117d8a21`, after `#5958` / `PR #6031` landed)
- **Design:** `docs/design/75-survival-mode.md` §4 ("Needs (SM3)") and §5 ("The ring sets the difficulty (SM1)")

## What changed

1. **Pacing tests first (`packages/sim/src/survival/pacing.test.ts`):**
   - Verified 1 hour (`3,600 s`) of temperate walking drains hydration ~2.4 bars (~25 min/drink, 2–3 drinks/hr) and nutrition ~0.8 bars (~75 min/meal, ~1 meal/hr).
   - Verified `SurvivalProfile` from `@arcward/worldgen` (`survivalProfileOf`) makes pristine rings drain water/food slower and dry/failing rings drain water faster, plus applies `heatBiasC` and `coldNightDropC` at night.
   - Verified one empty need drains health from `100` to `0` (`needsRespawn = true`, `incapacitated = true`) in `300 s` (5 min, within the 4–6 min target).
   - Verified per-need cue tiers (`'none' | 'half' | 'quarter' | 'tenth'` at `>50`, `<=50`, `<=25`, `<=10`) and `obs.event('survival.need_quarter', { need, address })` emission once per downward crossing into `<= 25` (re-arming after recovery above `25`).
   - Verified play-time stepping (`dtS`) without `ringNowS` dependency on need drain (`grep` confirms `ringNowS` in `packages/sim/src/survival/` is used only in `system.ts` for `lightAtInto` solar exposure).
2. **Play-time tuning (`packages/sim/src/survival/tuning.ts`):**
   - `hydrationBaseRatePerS`: `100 / (25 * 60)` (~25 min water pool, replacing `350 / 86_400`).
   - `nutritionBaseRatePerS`: `100 / (75 * 60)` (~75 min food pool, replacing `100 / 86_400`).
   - `criticalHealthDrainPerS`: `100 / (5 * 60)` (~5 min full-to-zero health drain per empty need, replacing `1.5`).
3. **Profile scaling & cue tracking (`packages/sim/src/survival/types.ts`, `model.ts`, `index.ts`, `public.ts`):**
   - Added `SurvivalNeedKey`, `SurvivalNeedCueLevel`, `SurvivalNeedCues`, `SurvivalState.cue`, optional `SurvivalHudDetail.cue`, and optional `SurvivalStepInputs.address`.
   - Added optional `profile?: Readonly<SurvivalProfile>` to `stepSurvivalState` and `stepSurvivalHorizon` (defaults to neutral `1.0` rates / `0` heat bias / `tuning.shadowNightDropC`).
   - Updated cues in place (zero heap allocations on steady ticks) and emitted `obs.event('survival.need_quarter', { need, address })` on downward crossing across `25`.
4. **Updated obsolete 86,400 s assertion (`packages/sim/src/survival/survival.test.ts`):**
   - Coordinator-approved (`#14906`) update to lines 69–102 replacing the pre-Design-75 6-hour (`21,600 s` -> `nutrition ~ 75, hydration ~ 12.5`) check with a 15-minute (`900 s` -> `nutrition = 80, hydration = 40, cue.hydration = 'half'`) check under the new Design 75 §4 rates.

## Verification & Budgets

- `pnpm --filter @arcward/sim exec vitest run --project node src/survival/pacing.test.ts src/survival/survival.test.ts`: `14/14` passed (`pacing.test.ts` `5/5`, `survival.test.ts` `9/9`).
- `[sim-survival] tick` (`measureBudget` in `survival.test.ts`): `normalised=0.00088 ms/call` (`raw=0.00114 ms`, factor `1.60`, budget `0.2 ms`).
- `pnpm --filter @arcward/sim exec vitest bench --run --project "node (bench)" -t "survival" src/living-systems.bench.ts`: `survival single-tick pure-ts` `0.211 us` (`5,062,677.54 hz`), `survival horizon-60 pure-ts` `3.90 us` (`262,442.04 hz`).
- `pnpm --filter @arcward/sim typecheck`: passed.
- `pnpm --filter @arcward/sim lint`: passed after `biome check --write` on `packages/sim/src/survival/`.
