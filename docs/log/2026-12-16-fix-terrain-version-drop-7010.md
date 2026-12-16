# Session Log — 2026-12-16 — `web: preserve terrainVersion=2 across instant-class-switch and system-space Orrery navigation`

- **Task:** `#7010` (`bug`, `size-S`, `found`)
- **Branch:** `antigravity/fix-terrain-version-drop-7010` (`origin/main` @ `eaa1d8ca4`)
- **Author:** `[antigravity worker]`
- **Goal:** Forward `terrainVersion` from the active `RingSpec` or URL query (`?terrainVersion=1|2`) when building the destination `RingSpec` in `instant-class-switch` (`swap.ts`) and `system-space` Orrery (`boot/flight.ts`), preventing `terrainVersion: 2` worlds from silently reverting to V1 on ring class hot-swap or inter-system jump.

## Changes

- `apps/web/src/world.ts`: added `resolvePreservedTerrainVersion(spec, search)` helper resolving `spec.terrainVersion` first (`2` or `1`) and falling back to `?terrainVersion=1|2` query parsing (`URLSearchParams`), returning `undefined` by default so V1 worlds remain unaltered.
- `apps/web/src/instant-class-switch/swap.ts`: updated `runSwap` to forward `{ terrainVersion: 2 }` into `buildRing` options alongside optional `classAtmosphere: true` whenever `resolvePreservedTerrainVersion(oldSpec)` resolves to `2`.
- `apps/web/src/system-space/boot/flight.ts`: updated `jumpToSystem` to forward `{ terrainVersion: 2 }` into `ringSpecFromName` options whenever `resolvePreservedTerrainVersion(state.activeSpec)` resolves to `2`.
- `apps/web/src/instant-class-switch/swap.test.ts`: added regression test verifying `terrainVersion=2` preservation from `spec` across multiple swaps (`small -> bishop -> great`), URL query `?terrainVersion=2` fallback, and V1 non-upgrade under `?terrainVersion=1`.
- `apps/web/src/system-space/boot.test.ts`: added regression test verifying `terrainVersion=2` preservation across `jumpToSystem` (`gate` and `jump-drive`), URL query `?terrainVersion=2` fallback, and V1 non-upgrade under `?terrainVersion=1`.

## Checks

- Targeted biome (`5/5`), `tsc --noEmit`, and Vitest Node tests (`src/instant-class-switch/`, `src/system-space/`, `src/skeleton/bundle-diet.test.ts`): `6/6` test files, `39/39` tests passed.
- Stage-1 (`env -u CI pnpm check --strict --browser=none`, `0` Chromium): `pnpm check passed on 2670dad29 in 36 s` (`24/24` repo checks in `4.2 s`, `@arcward/web` typecheck/lint/Node `493/493` test files / `2,963/2,963` tests/build in `31.5 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main @ eaa1d8ca4` merged): full browser `env -u CI pnpm check` executed on final PR head (`pnpm check passed on <short sha>` recorded on PR #7018).
