# Session Log: Fix `main-red` False Thermals Activation on Highland Ground Spawns

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-main-red-thermals-stub` (from `origin/main` @ `a8024e50a`)
- **Scope:** Tiny `main-red` fix for `#4779` (`452f6e3ad`) in `apps/web/src/thermals/stub.ts` + regression coverage in `apps/web/src/flags/ring-thermals.test.ts`.

## Root Cause

On unmodified `origin/main` (`a8024e50a`), `@arcward/web:test:browser` failed `src/mobile/integration.browser.test.ts:443` (`a laptop is unchanged > has the same overlay and first frame as with the phone flags off`) on `2/3` repeats (`--repeats 2`: initial run FAIL, 1st repeat FAIL) with:
- `"thermals": "12,656 228x12"` in `now` vs `"hidden"` in `main`, plus bottom-left HUD panel height/width compaction (`field-journal`, `mode`, `time`).

`apps/web/src/thermals/stub.ts` checked `if (h >= SKY_SPAWN_H_M) activate()` (`25 m`) against `m.pos.h`, which is **ring-datum elevation (terrain height + eye height)** rather than altitude above ground (AGL). Because `tessaly-dawn` spawns on foot on terrain above `25 m`, the first `500 ms` `view` tick falsely treated the ground spawn as a sky spawn, dynamically importing `thermals/boot.ts` and mounting the `thermals` panel mid-boot in a race against `laptopPage()`'s `firstFrame + 2 rAFs` layout snapshot (and defeating `#4779`'s bare-`/` deferral on any ring whose ground spawn elevation is `>= 25 m`).

## Fix

- **`apps/web/src/thermals/stub.ts`:**
  - Treat an initial `walk`-mode spawn as a sky spawn only when `app.address?.alt` is explicitly set and `>= SKY_SPAWN_H_M` (`mode === 'fly'` already activates immediately on line 71, as `placePlayer` places clear sky spawns in flight mode).
  - Subscribe to `app.onRingChange` to reset `spawnH = null` on hot ring swaps (and detach `offRing` in `cleanupStub`) so switching to a higher-elevation ring does not falsely trigger `h - spawnH >= ALOFT_CLIMB_M`.
- **`apps/web/src/flags/ring-thermals.test.ts`:** Added regression assertions covering highland ground walk spawn (`h = 120 m`), hot ring swap to higher ground (`h = 280 m`), and explicit `?alt=80` sky spawn.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/flags/ring-thermals.test.ts`: `1/1` file / `2/2` tests × 10 PASS (`1.21 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --repeats 3 src/mobile/integration.browser.test.ts`: `4/4` consecutive runs PASS (`26.03 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --repeats 5 src/mobile/integration.browser.test.ts`: `6/6` consecutive runs PASS (`0` flakes, zero `thermals.source.enter` on walk spawn).
- Full uncached `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (`51 s`, `0` cached):
  - `19/19` repo checks PASS.
  - `@arcward/web`: `lint`, `typecheck`, `build`, `test:node` (`278/278` files / `1,565/1,565` tests) PASS.
  - `@arcward/web:test:browser` (`36.7 s`, `0` cached): `chromium-isolated` `96/96` files / `257/257` tests PASS; `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` PASS (`11/11` total consecutive `mobile/integration.browser.test.ts` runs PASS).

