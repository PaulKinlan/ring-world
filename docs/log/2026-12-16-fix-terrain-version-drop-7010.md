# Session Log — 2026-12-16 — `web: preserve terrainVersion=2 across instant-class-switch and system-space Orrery navigation`

- **Task:** `#7010` (`bug`, `size-S`, `found`)
- **Branch:** `antigravity/fix-terrain-version-drop-7010` (`origin/main` @ `f33d21b76`)
- **Author:** `[antigravity worker]`
- **Goal:** Forward `terrainVersion` from the active `RingSpec` or URL query (`?terrainVersion=1|2`) when building the destination `RingSpec` in `instant-class-switch` (`swap.ts`) and `system-space` Orrery (`boot/flight.ts`), preventing `terrainVersion: 2` worlds from silently reverting to V1 on ring class hot-swap or inter-system jump.

## Changes

- `apps/web/src/world.ts`: added `resolvePreservedTerrainVersion(spec, search)` helper resolving `spec.terrainVersion` first (`2` or `1`) and falling back to `?terrainVersion=1|2` query parsing (`URLSearchParams`), returning `undefined` by default so V1 worlds remain unaltered.
- `apps/web/src/instant-class-switch/swap.ts`: updated `runSwap` to forward `{ terrainVersion: 2 }` into `buildRing` options alongside optional `classAtmosphere: true` whenever `resolvePreservedTerrainVersion(oldSpec)` resolves to `2`.
- `apps/web/src/system-space/boot/flight.ts`: updated `jumpToSystem` to forward `{ terrainVersion: 2 }` into `ringSpecFromName` options whenever `resolvePreservedTerrainVersion(state.activeSpec)` resolves to `2`.
- `apps/web/src/instant-class-switch/swap.test.ts`: added regression test verifying `terrainVersion=2` preservation from `spec` across multiple swaps (`small -> bishop -> great`), URL query `?terrainVersion=2` fallback, and V1 non-upgrade under `?terrainVersion=1`.
- `apps/web/src/system-space/boot.test.ts`: added regression test verifying `terrainVersion=2` preservation across `jumpToSystem` (`gate` and `jump-drive`), URL query `?terrainVersion=2` fallback, and V1 non-upgrade under `?terrainVersion=1`.

## Checks

- Targeted biome, `tsc --noEmit`, and Vitest Node tests (`src/instant-class-switch/`, `src/system-space/`, `src/skeleton/bundle-diet.test.ts`): verified below.
- Stage-1 (`env -u CI pnpm check --strict --browser=none`, `0` Chromium): executed on committed PR head; Stage-2 full browser `pnpm check` pending `[chromium-slot]`.
