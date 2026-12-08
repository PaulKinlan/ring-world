---
id: contract-craft
title: "Additive core contracts for tiered craft control and telemetry (#331)"
milestone: M2
wave: 11
package: packages/core
owns:
  - packages/core/src/craft.ts
  - packages/core/src/craft.test.ts
  - packages/core/src/messages.ts   # additive: CraftTier, CraftTelemetry, setCraftTier, setCraftOptions, craft
  - packages/core/src/messages.test.ts
  - packages/core/src/index.ts
depends_on: [sim-flycycle-and-boost]
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md, 14-threads-and-workers.md, 21-player-movement-and-camera.md, 30-accessibility.md]
---

## Goal

Add the minimal, strictly additive `@arcward/core` contract types and worker messages
needed to switch personal craft tiers (`none`, `suit`, `flycycle`, `ship`), forward
motion-comfort preferences (`reducedMotion`), and stream craft HUD telemetry from
`@arcward/sim` to `@arcward/ui` / `@arcward/web` behind `?flags=craft` (`Refs #331`, per
accepted decision `2026-12-08-flying-craft-in-m2`). Kept strictly additive so zero
existing `InputSnapshot`, `ViewSnapshot`, `World`, or mock objects break across any
workspace package.

## Consumes

- Existing `AnyMessage`, `MainToSim`, `SimToMain`, `MESSAGE_TYPES`, and `isMessage` from
  `packages/core/src/messages.ts`.
- Craft tier semantics and telemetry fields already implemented in `packages/sim/src/craft/`
  (`CRAFT_FLAG`, `CraftTier`, `MountedCraftTier`, `CraftState`) per
  `docs/tasks/sim-flycycle-and-boost.md`.

## Produces

- `packages/core/src/craft.ts` (re-exported via `packages/core/src/index.ts`):
  - `export const CRAFT_FLAG = 'craft';`
  - `export const CRAFT_TIERS = ['none', 'suit', 'flycycle', 'ship'] as const;`
  - `export type CraftTier = (typeof CRAFT_TIERS)[number];`
  - `export type MountedCraftTier = 'flycycle' | 'ship';`
  - `export function isCraftTier(value: unknown): value is CraftTier;`
  - `export interface CraftTelemetry` carrying finite craft status for main-thread HUD &
    comfort controls:
    - `readonly tier: CraftTier`
    - `readonly mounted: boolean`
    - `readonly speedMps: number`
    - `readonly velS: number`
    - `readonly velU: number`
    - `readonly velH: number`
    - `readonly altAglM: number`
    - `readonly energy: number` (`[0, 1]`)
    - `readonly boostActive: boolean`
    - `readonly overWater: boolean`
    - `readonly grounded: boolean`
    - `readonly airDensity: number`
    - `readonly effectiveG: number`
    - `readonly rollRad: number`
    - `readonly reducedMotion: boolean`
- `packages/core/src/messages.ts` (strictly additive):
  - `MainToSim`:
    - `| M<'setCraftTier', { tier: CraftTier }>`
    - `| M<'setCraftOptions', { reducedMotion?: boolean }>`
  - `SimToMain`:
    - `| M<'craft', CraftTelemetry>`
  - `MESSAGE_TYPES`: adds `setCraftTier: true`, `setCraftOptions: true`, and `craft: true`
    so `isMessage()` recognizes every new envelope.

## Steps

1. Write tests first in `packages/core/src/craft.test.ts` and
   `packages/core/src/messages.test.ts` covering `CRAFT_TIERS`, `isCraftTier` (accepting
   valid tiers and rejecting unknown values), and `isMessage` validation for
   `setCraftTier`, `setCraftOptions`, and `craft`.
2. Add `packages/core/src/craft.ts`, update `packages/core/src/messages.ts`, and re-export
   from `packages/core/src/index.ts`.
3. Run `pnpm --filter @arcward/core test`, `pnpm --filter @arcward/core lint`,
   `pnpm -w run typecheck` (or `pnpm turbo run typecheck`), and `node tools/check/src/cli.ts`.

## Definition of done

- Full-workspace typecheck across all packages passes with zero breaking changes to any
  existing exports, `ViewState`, or `InputState`.
- `@arcward/core` unit tests (`craft.test.ts`, `messages.test.ts`, `snapshots.test.ts`)
  and `node tools/check/src/cli.ts` pass cleanly.
- No visible effect on the page by itself; note so in the session log.

## Out of scope

- Expanding `ViewSnapshot` (`rollRad` / `discontinuity`) or `INPUT_BUTTONS` (left to a
  future `render-craft` contract when first-person craft geometry/horizon roll renders).
- Sim worker message handling (`sim-craft-bridge`), UI overlay & web flag wiring (`ui-craft`),
  first-person vehicle framing/VFX (`render-craft`), and procedural craft audio.
