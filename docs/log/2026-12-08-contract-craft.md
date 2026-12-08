# 2026-12-08 — `contract-craft`: additive core contracts for tiered craft control and telemetry (`Refs #331`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/contract-craft`
- **Task spec:** `docs/tasks/contract-craft.md` (`#797`, per `docs/decisions/2026-12-08-flying-craft-in-m2.md`)

## What I built

Added the minimal, strictly additive `@arcward/core` craft contract types and worker messages
needed for `sim-craft-bridge` (`packages/sim`) and `ui-craft` (`packages/ui`, `apps/web`)
behind `?flags=craft` (`Refs #331`), keeping existing `InputSnapshot` (`64 B`), `ViewSnapshot`
(`128 B`), `ViewState`, and existing exports completely unchanged:

- `packages/core/src/craft.ts` (re-exported via `packages/core/src/index.ts`):
  - `CRAFT_FLAG = 'craft'`, `CRAFT_TIERS = ['none', 'suit', 'flycycle', 'ship'] as const`
  - `CraftTier`, `MountedCraftTier`, `isCraftTier(value)`
  - `CraftTelemetry` (`tier`, `mounted`, `speedMps`, `velS`, `velU`, `velH`, `altAglM`,
    `energy`, `boostActive`, `overWater`, `grounded`, `airDensity`, `effectiveG`, `rollRad`,
    `reducedMotion`)
- `packages/core/src/messages.ts` (`MainToSim`, `SimToMain`, `MESSAGE_TYPES`):
  - `MainToSim`: `M<'setCraftTier', { tier: CraftTier }>`, `M<'setCraftOptions', { reducedMotion?: boolean }>`
  - `SimToMain`: `M<'craft', CraftTelemetry>`
- `packages/core/src/craft.test.ts` & `packages/core/src/messages.test.ts`:
  - Unit tests covering `CRAFT_TIERS`, `isCraftTier` validation, and `isMessage` recognition
    for `setCraftTier`, `setCraftOptions`, and `craft`.

No visible page effect by itself (`@arcward/core` contracts only); `0` GPU tests required.

## Verification

- `pnpm --filter @arcward/core test`: PASS (`12/12` files, `99/99` tests in `416 ms`)
- `pnpm exec biome check packages/core/src/`: PASS (`36` files, `0` errors)
- `pnpm turbo run typecheck --force`: PASS (`25/25` packages in `2.715 s`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
