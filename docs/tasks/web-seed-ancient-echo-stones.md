---
id: web-seed-ancient-echo-stones
title: "Deterministically seed ancient Builders' Echo-Stones near settlements on fresh rings"
milestone: M3
wave: 31
package: apps/web
owns:
  - apps/web/src/echo-stones/**
depends_on: [audio-echo-stones, worldgen-model-sites]
critical_path: false
size: S
design: [25-audio.md, 28-lore-and-discovery.md, 30-accessibility.md]
---

## Goal

Fix fresh-ring arrival having zero Echo-Stones even when `echo-stones` is enabled by default (`WORLD_OBJECTS_DEFAULT_FLAGS`): deterministically seed 2–4 subtle ancient Builder resonance Echo-Stones near local settlement clusters (`modelSitesFor` / `RingContext`) as read-only ambient monoliths (never consuming the player's `24`-stone placement cap, silent in airless vacuum / `'wrecked'` hulls, and strictly preserving press-to-play default and zero remote network calls on `/r/` or bare `/`).

## Consumes

- `modelSitesFor`, `MODEL_SITE_TILE_LEVEL`, `RingContext`, `heightAt` (`@arcward/worldgen`)
- `EchoStoneRecord`, `validateEchoStonePlacement`, `MAX_ECHO_STONES_PER_RING` (`@arcward/sim`)
- `EchoStonesController`, `EchoStonesRenderRelay`, `isEchoStoneRingSilent` (`apps/web/src/echo-stones/`)

## Produces

- Pure deterministic seeder (`apps/web/src/echo-stones/ancient-seed.ts`): `seedAncientEchoStones(ctx: RingContext, pos: RingPos, maxCount?: number): EchoStoneRecord[]` (tagged `authorId: 'ancient:builders'`, stable IDs, excluded from `count` toward user `24`-stone limit and excluded from `POST` shared-world writes)
- Integration in `apps/web/src/echo-stones/boot.ts` merging local seeded ancient Echo-Stones with user/shared `RingEchoStoneLog` items for `EchoStonesRenderRelay` and Tier 1 captions

## Steps

1. Write unit & relay tests first in `apps/web/src/echo-stones/boot.test.ts` and `render-bridge.test.ts` verifying: fresh ring yields `>= 1` ancient monolith near local settlement clusters, seeded stones use valid Tier 1 builder phrases (`direction`, `subject`, `distance`, `glyph`), never emit remote HTTP fetches on `/r/` or bare `/`, never block user placement up to the full `24`-stone cap, never auto-play audio without explicit press/opt-in, and hide cleanly on airless/wrecked rings (`isEchoStoneRingSilent`).
2. Implement `apps/web/src/echo-stones/ancient-seed.ts` deriving placement from local `modelSitesFor` cluster anchors (falling back to deterministic ring-seeded dry monolith clearings, strictly avoiding O'Neill Option B glass strips and submerged ground).
3. Wire into `apps/web/src/echo-stones/boot.ts` so moving across sectors updates nearby ancient relics cleanly and exposes `Mute Ancient Stones` / `Play` cleanly via existing Tier 1 controls (`KeyN` / list item).

## Definition of done

- `apps/web/src/echo-stones/` unit and browser tests pass (`pnpm check --strict`), verifying determinism, Option B safety, press-to-play audio policy, zero `/r/` egress, and `24`-stone user cap preservation.
- Logged in `docs/log/`.

## Out of scope

- Changing `packages/sim/src/echo-stones/` (`RingEchoStoneLog` placement cap stays unmodified).
- Changing `packages/render/src/echo-stones/` shaders (`EchoStonesPass` renders merged relay items).
