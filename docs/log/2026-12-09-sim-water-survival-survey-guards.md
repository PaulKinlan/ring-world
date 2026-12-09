# 2026-12-09 — Defensive Hardening of `packages/sim/src/{water,survival,survey}`

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-sim-water-survival-survey-guards` (from `origin/main@2c0a0612`)
- **Refs:** `#264`, `#581`, `#845`, `#994`, `#1329`, `#1514`, `#1653`, `#1732`

## Bugs Found & Fixed

### `packages/sim/src/survey/`
- `arch.ts` (`viewDirection`, `sNormAtPos`, `wrappedAbsS`, `intersectRingArch`): guarded non-finite `yaw`/`pitch` fallback to `[1, 0, 0]`; added overflow-safe `sNormAtPos`/`wrappedAbsS` helpers that reduce `pos.ts0` modulo `circumferenceM / TILE_BASE_M` before multiplying by `TILE_BASE_M` so extreme `ts0` values (`+-1e305`) stay finite cleanly in `[0, 1)` / `[0, circumferenceM)`.
- `survey.ts` (`surveyViewWithHit`): replaced direct `absS(...)` scaling (at ground/water sector lookup and `artificial` ray inspection `sNorm`) with `wrappedAbsS`/`sNormAtPos`; added `groundHit.distM >= 0` check so degenerate negative ground raycast distances cannot shift hits backward; added missing `.artificial` null guard cleanly on `spec.light`.
- `artificial-state.ts` (`findRepairableRelayNear`): guarded stubbed `spec.light.kind === 'artificial'` configs missing `.artificial`.
- `system.ts`: guarded `world.ring.light?.kind === 'artificial' && world.ring.light.artificial` cleanly.

### `packages/sim/src/water/`
- `state.ts`: extended `isFullRingSpec` to reject non-finite or `<= 0` `radiusM` before calling `ringContext()`; widened `resetWaterIfPresent` check to clear residual `depthM`, `feetDepthM`, `flowS`, `flowU`, or finite `surfaceM` fields cleanly.
- `system.ts`: added `widthM > 0` and `radiusM > 0` guards alongside `isValidCircumference(world.ring.circumferenceM)`.
- `controller.ts` (`waterStep`, `stepSwim`): resets stale swim/wade state via `resetWaterIfPresent(world)` when `waterEnabled(world)` becomes false mid-swim or `circumferenceM` is invalid; clamped pathological `dtS` spikes in `stepSwim` (`Math.min(dtS, 60)`) so extreme frame deltas cannot blow up swimmer coordinates.

### `packages/sim/src/survival/`
- `model.ts` (`stepSurvivalState`): sanitizes externally corrupted `NaN`/`Infinity` `health`, `hydration`, `nutrition`, `warmth`, and `air` upfront before `health <= 0` escalation so `NaN` health cleanly triggers incapacity/respawn instead of staying `NaN`; guards negative or `NaN` `tuning.safeFallSpeedMps` / `fallDamagePerMps` and skips fall damage on `dt <= 0` so negative damage tuning cannot heal and zero-dt steps cannot emit fake fall impacts.
- `system.ts`:
  - `isNearShelter`: added `isValidGeometryRing(world.ring)` + `isFinitePos` checks before `deltaPosS` so registering a shelter on a degenerate `RingSpec` (`circumferenceM <= 0`) never throws `RangeError` / `Error`.
  - `setSurvivalShelterPos`: stores a distinct cloned `RingPos` on exposed `state.shelterPos` so external mutations never tamper with internal respawn target `rt.shelterPos`, and falls back to `DEFAULT_SURVIVAL_TUNING.defaultShelterRadiusM` when invalid `radiusM` is passed.
  - `setSurvivalEnvironment`: copies only whitelisted own numeric/boolean properties via `Object.hasOwn(..., key)` cleanly, isolating `__proto__` / inherited keys and malformed inputs.
  - `system.tick`: wraps extreme `pos.ts0` modulo `circumferenceM / TILE_BASE_M` cleanly before `lightAtInto`; skips fall-pose stepping on `dtS <= 0` / non-finite ticks (except explicit teleports/fly jumps) so `dt = 0` pause ticks neither drop fall velocity nor trigger zero-dt fall damage.

## Tests & Checks (Post-Final Edit)

- Added targeted regression specs in `water.test.ts` (`25/25`), `survival.test.ts` (`8/8`), and `survey.test.ts` (`12/12`).
- `pnpm exec biome check` on 12 modified sim files (`11ms`) — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo run typecheck lint --affected` — PASS (`14/14` tasks, `1.467s`; `@arcward/sim:lint` `199` files).
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`45 passed | 1 skipped (46)`** files, **`379 passed | 1 skipped (380)`** tests (`8.29s`; pre-existing `.skip` in `src/water/capture.test.ts`; `[sim-survival] tick normalised=0.00094 ms/call`).
- `pnpm --filter @arcward/web exec vitest run --project node` — PASS (`119/119` files, `542/542` tests, `6.49s`).
- `pnpm --filter @arcward/web build` — PASS (`651ms`).
