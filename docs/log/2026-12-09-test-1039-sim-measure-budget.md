# 2026-12-09 — Refs `#1039`: migrate `@arcward/sim` timing budget tests onto `measureBudget`

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Issue:** Refs #1039 (`test: move the remaining hand-timed checks onto measureBudget (@arcward/perfkit)`)
- **Branch:** `antigravity/test-1039-sim-measure-budget`

## Changes

Migrated all 10 remaining hand-timed CPU budget test files in `packages/sim` from raw `performance.now()` checks onto `measureBudget` from `@arcward/perfkit` (zero `package.json` or `pnpm-lock.yaml` edits since `#1037` already added `@arcward/perfkit` to `@arcward/sim`):

1. `packages/sim/src/artifacts/artifacts.test.ts` (idle & active 32-bottle budgets)
2. `packages/sim/src/atlas/atlas.test.ts` (`sim-atlas` per-tick budget)
3. `packages/sim/src/cairns/cairns.test.ts` (idle & active 80-cairn budgets)
4. `packages/sim/src/core/sim.test.ts` (`stepWorld` clock + fly tick budget)
5. `packages/sim/src/craft/step.test.ts` (`stepCraft` flycycle & ship tick budgets)
6. `packages/sim/src/craft/system.test.ts` (`stepWorld` craft bridge tick budgets)
7. `packages/sim/src/digging/digging.test.ts` (`digging.tick` idle, cold multi-chunk dig, and warm fill budgets)
8. `packages/sim/src/markings/markings.test.ts` (idle & active 256-marking budgets)
9. `packages/sim/src/player/system.test.ts` (hilly-ground player controller tick budget)
10. `packages/sim/src/replay/replay.test.ts` (`InputRingBuffer.record` CPU overhead budget)

Left untouched: `packages/sim/src/core/worker.browser.test.ts` (checks worker `tickTimeMs` vs `performance.timeOrigin + performance.now()`, not a CPU budget test) and `packages/sim/src/water/capture.test.ts` (skipped manual trace capture script without budget assertions).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/sim` `typecheck` & `lint` (`95` files, `0` issues): PASS
- `@arcward/sim` Node Vitest (full suite): **24/24** active files (1 skipped), **215/215** active tests PASS (`4.15 s` total)
  - `artifacts`: `idle=0.019 us/tick`, `active(32)=11.01 us/tick`
  - `atlas`: `0.0198 ms/tick`
  - `cairns`: `idle=0.152 us/tick`, `active(80)=1.97 us/tick`
  - `core/sim`: `0.25 us/tick`
  - `craft/step`: `flycycle=0.96 us/tick`, `ship=0.75 us/tick`
  - `craft/system`: `flycycle=24.69 us/tick`, `ship=17.57 us/tick`
  - `digging`: `idle=0.04 us/tick`, `cold=0.09 ms`, `warm=0.18 ms`
  - `markings`: `idle=0.027 us/tick`, `active(256)=0.022 us/tick`
  - `player`: `5.36 us/tick`
  - `replay`: `0.124 us/tick`
