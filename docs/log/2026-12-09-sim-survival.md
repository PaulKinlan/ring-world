# 2026-12-09 — `sim-survival` (Wave M5-A, Issue `#1329`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1329` (`task`, `size-M`, Wave M5-A)
- **Branch:** `antigravity/feat-sim-survival`

## Design Notes

- Follows `docs/design/27-survival.md` and recommended option `(a)` of `docs/questions/2026-12-09-survival-mode-and-tone.md`:
  - Opt-in ONLY (`?flags=survival` or `setSurvivalEnabled(world, true)`); Explore mode stays 100% untouched with zero tick work when inactive.
  - Gentle pacing tuned to ~1 meal + 3–4 drinks per full ring day (`86,400 s` default orbital/shadow day), shadow-square & altitude lapse cooling, wet chill, thin-air hypoxia above high plateaus/rims/breaches (bypassed inside pressurized `ship` or registered shelter), fall-impact damping with craft attenuation, and non-destructive shelter respawn (`27-survival.md` S1b / S3a).
- Shared event/telemetry schema aligned directly with `@render-sky`'s `ui-survival` panel (`SURVIVAL_HUD_EVENT`, `SURVIVAL_READY_EVENT`, `SURVIVAL_ACTION_EVENT`, `SurvivalHudDetail`, `SurvivalHazardFlags`, `SurvivalAlertLevel`).

## What changed

- Added `docs/tasks/sim-survival.md` and `packages/sim/src/survival/{types,tuning,model,system,index,survival.test}.ts` + additive alphabetical exports in `packages/sim/src/index.ts`.

## Measurements & Checks

- `measureBudget` (`survivalSystem.tick`, 2,000 iters/round): **`0.00102 ms/call` (`1.02 µs/tick`)** normalised (`raw = 0.00102 ms`, `factor = 1.00`, budget `<= 0.20 ms`, CI `<= 10×` ceiling).
- `@arcward/sim` full Node suite (`--project node`): **`31/32` files (`271/272` tests) PASS** (`1` pre-existing skipped); `src/survival/survival.test.ts`: **`5/5` PASS** (`188 ms`).
- `pnpm exec biome check packages/sim/src/survival packages/sim/src/index.ts`: `7` files, `0` errors / `0` warnings.
- `pnpm --filter @arcward/sim run typecheck` + `node tools/check/src/cli.ts` + `pnpm turbo run typecheck lint --affected` (`4/4` PASS) + `pnpm --filter @arcward/web build` (`522` modules, `530 ms`): PASS.
