# 2026-12-08: Fix river ephemeral flag flipping across province borders (#371)

**Agent:** Antigravity (Gemini 4 Neon)
**Issue:** #371
**Branch:** `antigravity/fix-371-ephemeral-border`

## What was wrong

In `packages/worldgen/src/water/network/tree.ts`, `finishTree` marked a channel `CELL_EPHEMERAL` when `dry && b.qExt[idx] < 0.5 * q`. Two bugs followed from this at province borders:

1. **Dry-to-dry crossings flipped perennial.** An inflow crossing from an arid upstream province was added unconditionally to `b.qExt` in the downstream province, so the downstream province treated that arid inflow as perennial external water even though it came from a dry province.
2. **Ring-scale vs. lattice mismatch at outflows.** `buildTree` already forces `outCell`'s discharge to the ring-scale crossing's `dischargeM3s` so both provinces size the border channel alike, but `outCell`'s `CELL_EPHEMERAL` flag still read `b.qExt[outCell]` from the local lattice. On `small/amber-reach` (`1045 -> 1052`), province `1046` sends `545 m³/s` of perennial rim-cascade water into `1045`, which drains into a sea cell inside `1045` rather than reaching `1045`'s outflow cell (`9116`). As a result, `1045`'s outflow cell was marked ephemeral (`CELL_RIVER | CELL_EPHEMERAL`) while `1052`'s inflow cell (`20985`) was marked perennial (`CELL_RIVER`) at the same `565.57 m³/s` crossing.

## What changed

- `packages/worldgen/src/water/network/province.ts`: Track `outPerennialQ` (runoff from non-arid provinces `rainMm >= DRY_RAIN_MM` plus flowing rim cascades, scaled identically through discharge saturation) alongside `outQ` in `outflowDischarge`, and export `outflowPerennialDischarge(ctx, id)` and `outflowEphemeral(ctx, id)`.
- `packages/worldgen/src/water/network/crossings.ts`: Add `ephemeral: boolean` to `Crossing`, populated from `outflowEphemeral(ctx, from)` so both provinces compute the same crossing state bit for bit.
- `packages/worldgen/src/water/network/pack.ts`: Pack `crossing.ephemeral` into the previously reserved `u8` byte at offset `+1` of each 48-byte crossing record (no size change; `WATER_NETWORK_VERSION` unchanged) and restore it in `unpackNetwork`.
- `packages/worldgen/src/water/network/tree.ts`: Track `qPerennial` (non-arid local runoff, fractional perennial inflow via `outflowPerennialDischarge(ctx, c.from)`, flowing rim cascades) separately from `qExt` (which still ensures any inflow cell with `area < CHANNEL_MIN_CELLS` forms a channel). Align `outCell` with `outflow.ephemeral` and `outflowPerennialDischarge(ctx, provinceId)`, and mark non-outflow channels `CELL_EPHEMERAL` whenever `qPerennial < 0.5 * q` so ring-scale and lattice-scale accounting agree on mixed-source flows.
- `packages/worldgen/src/water/carve/prepare.ts`: Set `SEG_DRY` on the border inflow segment (`crossing -> x.cell`) from `x.ephemeral`, guaranteeing the outflow and inflow segments meeting at a crossing always agree.
- `packages/worldgen/src/water/network/network.test.ts`: Add regression tests covering `small/amber-reach` (`1045 -> 1052`), border agreement for `CELL_EPHEMERAL` and carved `SEG_DRY` across all five ring presets (including ephemeral-into-dry and perennial crossings), fractional perennial inflow accounting on mixed-source crossings, and `ephemeral` round-trip through `packNetwork` / `unpackNetwork`.
- `packages/worldgen/src/water/network/golden.json`: Regenerated water network golden fingerprints (`GEN_VERSION = 1-dev`) because packed crossing byte `+1` now records `ephemeral` and downstream `CELL_EPHEMERAL` flags now agree across province borders. Terrain, overview, climate, tree-shape, and plant-placement goldens are unchanged.

## Checks run

- `pnpm --filter @arcward/worldgen test` (Node + Chromium): 37/37 test files passed (110/110 tests, 1 skipped), including `water/network/golden.test.ts` and `water/network/golden.browser.test.ts` matching bit for bit.
- Water network timing (Node): bishop 6.5 ms, great 3.3 ms, orbital 3.3 ms, small 9.8 ms, tuned 8.9 ms per province (budget 50 ms).
- `pnpm check` (affected workspace: layers, imports, determinism, task files, WGSL, typecheck, lint, tests): verified green before opening PR.
