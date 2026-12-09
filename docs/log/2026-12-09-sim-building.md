# 2026-12-09 — `sim-building` (Wave M4-C, Issue `#1370`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1370` (`task`, `size-M`, Wave M4-C)
- **Branch:** `antigravity/feat-sim-building`

## Design Notes

- Follows `docs/design/10-digging-and-building.md` & `27-survival.md`, paired cleanly with `@render-post`'s `render-building` (`#1366`):
  - 5 modular structural parts (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`), 2.0 m × 1.5 m snap grid, slope/reach/support/overlap validation, and `ts0 = 0` wrap safety.
  - Zero-allocation SoA `BuildingPartInstanceBuffer` matching `FaunaCreatureBuffer` conventions (`ts0/u` `Float64Array`, `s/h/yawRad/scaleXYZ/patina` `Float32Array`, `partKindId/enclosed` `Uint8Array`, `seed` `Uint32Array`).
  - Enclosed-shelter evaluation (`detectEnclosedShelter`) detecting >= 3 perimeter wall/beam supports + overhead roof coverage around a sheltered space or `shelter-beacon`.

## Measurements & Checks

- `biome check --write packages/sim/src/building packages/sim/src/index.ts`: `Checked 7 files in 65ms. No fixes applied.`
- `pnpm --filter @arcward/sim run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/sim exec vitest run --project node`: `31 passed | 1 skipped (32)` files (`270 passed | 1 skipped (271)` tests, `src/water/capture.test.ts` pre-existing skipped); `src/building/building.test.ts` `4/4` PASS (`167ms`).
- `@arcward/perfkit` `measureBudget`: `[sim-building] tick(64 parts) normalised=0.00002 ms/call (raw=0.00003 ms, factor=6.00, budget=0.2 ms)`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- `pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`1.384s`).
- `pnpm --filter @arcward/web build`: `563 modules transformed`, `built in 814ms`.
