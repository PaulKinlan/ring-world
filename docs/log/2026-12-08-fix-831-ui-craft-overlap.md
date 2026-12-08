# 2026-12-08 — Fix `#831`: Eliminate `1280×720` corner overlap and collapse `Foot` telemetry (`packages/ui`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/fix-831-ui-craft-overlap` (from `origin/main@42b4dc9`)
- **Issue:** `Closes #831` (`found` bug filed while verifying `?flags=craft` on `1280×720`)

## Root cause

At standard `1280×720` desktop height, `packages/ui/src/panels/craft/panel.ts` rendered in `bottom-left` (`order: 20`) beneath `time` and `mode` with all flight-telemetry rows expanded even when on `Foot` (`tier === 'none'`). Stacking `time` + `mode` + `craft` in `bottom-left` caused `bottom-left` to overlap `controls-hint` (`top-left`, `order: 10`) on initial load.

## Fix

- **`packages/ui/src/panels/craft/panel.ts`**:
  - Moved the Craft panel to `area: 'bottom-right', order: 0` (directly above the compact `Privacy` button on the otherwise empty right column, leaving the entire left column `ring-picker` + `controls-hint` + `time` + `mode` clear with generous headroom even when `Tour` or `Orrery` expands).
  - Wrapped flight-only telemetry (`grid`, `meterWrap`, `footRow`) in `.aw-craft-instruments` (`hidden` when `craft.tier === 'none'`), so on `Foot` only the tier selector (`Foot | Suit | Flycycle | Ship`) and concise cycling hint render, expanding cleanly when equipping `Suit`, `Flycycle`, or `Ship`.
- **`packages/ui/src/panels/craft/panel.browser.test.ts`**:
  - Updated corner assertion to `aw-bottom-right`.
  - Added `#831` regression test inside `1280×720` (`mountFake`): verifies `.aw-craft-instruments` stays hidden on `Foot` (`tier: 'none'`) and opens on `Ship`, while asserting `top-left.bottom < bottom-left.top - 12` and `top-right.bottom < bottom-right.top - 12` for both `none` and `ship`.
- **`docs/tasks/ui-craft.md`**: updated panel corner & `Foot` collapse behavior per `AGENTS.md`.

## Measurements & Verification

- `pnpm exec biome check packages/ui/src/panels/craft/`: PASS (`4` files, `0` issues)
- `pnpm --filter @arcward/ui typecheck`: PASS
- `pnpm --filter @arcward/ui test`: PASS (`35/35` files, `209/209` tests in `4.53 s`)
  - `craft panel render mean`: **`0.015 ms`** (budget `< 0.200 ms`)
  - `ui panel craft`: **`0.0001 ms/frame`** (budget `< 0.200 ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
