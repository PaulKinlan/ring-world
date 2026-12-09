---
id: sim-survival
title: "Opt-in M5 survival needs, hazards, thermal chill, hypoxia, and shelter recovery (#1329)"
milestone: M5
wave: 18
package: packages/sim
owns:
  - docs/tasks/sim-survival.md
  - packages/sim/src/survival/**
  - packages/sim/src/index.ts        # additive re-exports strictly between ./survey/ and ./thermals/
depends_on: []
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 20-core-loop.md
  - 27-survival.md
---

## Goal

Add the opt-in **Wave M5-A Survival system** (`?flags=survival`) per `docs/design/27-survival.md`
and recommended option `(a)` of `docs/questions/2026-12-09-survival-mode-and-tone.md` so default
Explore mode stays untouched (`active === false` and zero per-tick simulation cost unless
explicitly enabled via `?flags=survival` or `setSurvivalEnabled(world, true)`).

## Contract (`packages/sim/src/survival/**`, exported via `@arcward/sim`)

- Flag & UI bridge constants (`packages/sim/src/survival/types.ts`):
  - `SIM_SURVIVAL_FLAG = 'survival'`
  - `SURVIVAL_HUD_EVENT = 'arcward:survival'`
  - `SURVIVAL_READY_EVENT = 'arcward:survival-ready'`
  - `SURVIVAL_ACTION_EVENT = 'arcward:survival-action'`
  - `SURVIVAL_ACTIONS = ['drink', 'eat', 'rest-warm', 'respawn']`
- Snapshot types (`SurvivalAlertLevel`, `SurvivalHazardFlags`, `SurvivalState`,
  `SurvivalHudDetail`, `SurvivalEnvironmentInput`, `SurvivalTuning`):
  - Needs in `[0, 100]`: `hydration`, `nutrition`, `warmth`, `air`, `health`.
  - Environmental context: `ambientTempC`, `airDensity`, `wetness` (`[0, 1]`), `sheltered`,
    `pressurized`, `alert` (`'nominal' | 'advisory' | 'warning' | 'critical'`),
    `needsRespawn`, `lastFallSpeedMps`, `lastFallDamage`, `respawnCount`, `shelterPos`.
- Pure deterministic kernel (`packages/sim/src/survival/model.ts`) & runtime/actions
  (`packages/sim/src/survival/system.ts`, auto-discovered at `order: 230`):
  - `stepSurvivalState`, `DEFAULT_SURVIVAL_TUNING`, `getSurvivalState`,
    `survivalEnabled`, `setSurvivalEnabled`, `setSurvivalEnvironment`,
    `setSurvivalShelterPos`, `drinkFreshwater`, `consumeNativeFood`,
    `restAtShelter`, `respawnAtShelter`, `BUDGET_SURVIVAL_TICK_MS = 0.2`.

## Budgets & Checks

- `BUDGET_SURVIVAL_TICK_MS = 0.2` ms real CPU budget per tick via `@arcward/perfkit`
  `measureBudget` (`<= 10×` Rule-9 CI ceiling).
- Zero per-frame heap allocations (`WeakMap<World, SurvivalRuntime>`), zero `Math.random()`,
  zero `packages/core` edits, zero raw `performance.now()` in `*.test.ts`.
