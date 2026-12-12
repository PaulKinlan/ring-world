# 2026-12-11 — Fix #5199: Drive `walk-mechanics.browser.test.ts` steps by simulated `timeS` under parallel load

**Tool / Model:** Antigravity (`ui-craft`)  
**Issue:** [#5199](https://github.com/PaulKinlan/ring-world/issues/5199)  
**Branch:** `antigravity/fix-5199-walk-mechanics-jump-flake`

## Root cause

In `apps/web/src/skeleton/walk-mechanics.browser.test.ts`, steps 1–4 drove walking, sprinting, strafing, reversing, and jumping using fixed wall-clock `setTimeout` sleeps (`400 ms` / `600 ms` / `480 ms` for `12 × 40 ms` jump polls with `keyup Space` at `i === 4`). Because `TickLoop` (`packages/sim/src/core/loop.ts`) caps catch-up at `MAX_CATCH_UP = 5` ticks per `pump()` (~`83.3 ms` max sim advancement per worker wakeup), multi-package Chromium load can advance far less than `0.4 s` of simulated physics inside `480 ms` of wall clock—causing jump peak sampling to stop before ascending `> 0.4 m` (`0.0198 m` observed on `PR #5180`).

## What we did

- **`apps/web/src/skeleton/walk-mechanics.browser.test.ts`:** Replaced fixed wall-clock step sleeps in steps 1–4 with a `waitSimDelta(minDeltaS, onPoll?, maxWallMs?)` helper backed by `readCurrentView().timeS` (bounded by a `15_000 ms` wall safety deadline):
  - All distance assertions (`stepM > 0.6`, `totalWalkM > 3.5`, `sprintM > 2.5`, strafe/reverse `> 0.5`), vertical jump lift (`maxH - preJumpH > 0.4`), and `'walk'` mode assertions stay unchanged.
  - Step 4 settles `0.18 s` of sim time after `KeyS` before sampling `preJumpH`, holds `Space` for at least `0.18 s` of sim time (`onPoll`), and samples peak height across `1.0 s` of sim time so worker catch-up capping never misses the jump apex.

## Checks

- Pending off-GPU `pnpm check --strict --browser=none` and queued `[chromium-slot]` `3×` repeat + `pnpm check --strict`.
