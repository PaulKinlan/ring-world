# 2026-12-08 — Task specs: `contract-craft`, `sim-craft-bridge`, and `ui-craft`

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/docs-331-craft-specs`
- **Reference:** `Refs #331`, `docs/decisions/2026-12-08-flying-craft-in-m2.md`, `docs/tasks/sim-flycycle-and-boost.md`

## What I did

Authored the three concrete M2 task specifications enabling end-to-end interactive gameplay,
controls, and telemetry HUD behind `?flags=craft` cleanly on top of the merged `packages/sim/src/craft/**`
physics module (`#615`), following `docs/decisions/2026-12-08-flying-craft-in-m2.md` ("Input, UI
and render work for craft need their own task files"):

1. **`docs/tasks/contract-craft.md`** (`wave: 11`, `package: packages/core`, `size: S`):
   - Strictly additive `@arcward/core` contracts in `packages/core/src/craft.ts`
     (`CRAFT_FLAG`, `CRAFT_TIERS`, `CraftTier`, `MountedCraftTier`, `isCraftTier`, `CraftTelemetry`)
     plus `MainToSim` (`setCraftTier`, `setCraftOptions`) and `SimToMain` (`craft`) in
     `packages/core/src/messages.ts` (`MESSAGE_TYPES`).
   - Leaves existing `INPUT_SNAPSHOT_BYTES = 64` and `VIEW_SNAPSHOT_BYTES = 128` (`ViewState`
     test invariants in `packages/core/src/layouts/snapshots.test.ts`) completely untouched.
2. **`docs/tasks/sim-craft-bridge.md`** (`wave: 12`, `package: packages/sim`, `size: S`):
   - Wires `setCraftTier`, `setCraftOptions` (`reducedMotion` propagation into `CraftControls`
     inside `packages/sim/src/craft/system.ts`), and 10 Hz / transition-aware `'craft'` telemetry
     emission in `packages/sim/src/worker.ts` strictly when `world.flags.has('craft')` is true.
3. **`docs/tasks/ui-craft.md`** (`wave: 12`, `package: packages/ui`, `size: M`):
   - Adds optional `UiState.craft` / `UiApi.setCraftTier` / `UiApi.setCraftReducedMotion`
     in `packages/ui/src/types.ts`, the new `packages/ui/src/panels/craft/` HUD panel (`area: 'bottom-left'`,
     `order: 20`, hidden whenever `?flags=craft` is absent) with `Foot`/`Suit`/`Flycycle`/`Ship`
     selector, `KeyG` shortcut, boost capacitor meter, altitude AGL / water-skim tag, `effectiveG`
     orbital-unloading indicator, `airDensity` vacuum transition, and `Calm roll` comfort toggle,
     plus lazy `apps/web/src/flags/craft.ts` / `apps/web/src/craft/` wiring.

## Facts verified against the codebase

- Confirmed `KeyG` has zero collisions across `packages/ui/` and `apps/web/` (`1`–`9` are used by
  `instant-class-switch` / `shader-debug`, `F` by fly mode, `E` survey, `C` crouch, `H` clean view,
  `M`/`R`/`T`/`K`/`Tab`/`Esc` by existing overlay panels).
- Confirmed `packages/sim/src/craft/{state,system}.ts` already handles `INPUT_BUTTONS.run`, `jump`,
  `crouch`, `moveX`, and `moveY`, plus `setCraftTier(world, tier)` and `getCraftState(world)`, leaving
  only `reducedMotion` runtime state and `packages/sim/src/worker.ts` messaging to bridge.
- Confirmed `apps/web/src/flags/ui-onboarding-and-privacy.ts` uses additive lazy spread adapters
  (`instantClassSwitchUiApi`, `touchUiApi`, `mobileLayoutUiApi`, `qualityUiApi`).

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm -s tasks`: PASS
- `pnpm lint`: PASS
- Pure `docs/` specification change; `0` GPU tests required.
