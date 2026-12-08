# 2026-12-08 — Fix #817: Clamp ocean seabed height to sea level for Fly swaps

**Tool / model:** Antigravity (`render-terrain`, `hydrogen-l-tf-xhigh`)
**Issue:** #817 (`bug`, `size-S`, `found`)
**Branch:** `antigravity/fix-817-ocean-fly-clearance`

## Root cause

In `apps/web/src/instant-class-switch/swap.ts`, when `currentView.mode === 'fly'` and `preserveView` is enabled, `oldGroundH` and `newGroundH` were read directly from `oldGround.heightAt(...)` and `newGround.heightAt(...)`.

Over ocean areas, seabed terrain height is negative (for example, `-247.542 m` on `tuned`), while the rendered water surface and flight altitude floor sit at sea level (`DEFAULT_WATER_LEVEL_M = 0` in `packages/sim/src/player/place.ts`). Swapping in `Fly` mode over land (`2400.334 m`) at `+201.65 m` clearance onto an ocean seabed (`-247.542 m`) yielded `altM = -247.542 + 201.65 = -45.89 m <= 0`, causing `resolvePlacement` (`opts.altM > groundH && opts.altM > baseWaterM`) to reject `'fly'` and drop the player to `'walk'`. Swapping away from ocean terrain also inflated outgoing clearance by seabed depth.

## Changes

- `apps/web/src/instant-class-switch/swap.ts`:
  - Added a local `clampToSeaLevel(h)` helper (`Number.isFinite(h) ? Math.max(0, h) : 0`) and applied it to both `oldGroundH` and `newGroundH` in the `fly && preserveView` branch.
- `apps/web/src/instant-class-switch/swap.test.ts`:
  - Added `'clamps submerged seabed heights to sea level for Fly clearance (#817)'` covering:
    - `(a)` Land (`+2400.334 m`) + `+201.65 m` clearance -> seabed (`-247.542 m`) preserves `'fly'` with `altM ≈ 201.65 m`.
    - `(b)` Ocean seabed (`-247.542 m`) at `+201.65 m` -> land (`+11.537 m`) measures clearance from `0 m` sea level (`altM ≈ 213.187 m`), without inflating by seabed depth.
    - `(c)` Non-finite `NaN` ground samples fall back safely to `0 m` sea level.

## Checks & measurements

- `pnpm --filter @arcward/web exec biome check --write src/instant-class-switch/`: `Checked 5 files in 5ms. No fixes applied.`
- `pnpm --filter @arcward/web exec vitest run --project node src/instant-class-switch/swap.test.ts src/app.test.ts`: `2 passed (2)` files, `9 passed (9)` tests (`5/5` in `swap.test.ts`, `4/4` in `app.test.ts`, `531ms`).
- `TURBO_SCM_BASE=origin/main pnpm check`:
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
  - `@arcward/web:lint`: `Checked 154 files in 40ms. No fixes applied.`
  - `@arcward/web:typecheck`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json` passed (`1.016s`).
  - `@arcward/web:test`: `vitest run --passWithNoTests` (`52 passed (52)` files, `302 passed (302)` tests) + `vitest run --config vitest.copy.config.ts` (`17 passed (17)` files, `88 passed (88)` tests, `16.70s`).
  - Turbo summary: `3 successful, 3 total`, `46.104s`.
