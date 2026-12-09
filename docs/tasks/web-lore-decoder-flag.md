---
id: web-lore-decoder-flag
title: "Lazy ?flags=lore-decoder ring lore, inscription scanner & script-decoder bridge"
milestone: M4
wave: 19
package: apps/web
owns:
  - apps/web/src/flags/lore-decoder.ts
  - apps/web/src/flags/lore-decoder.test.ts
  - apps/web/src/lore-decoder/**
depends_on:
  - worldgen-lore
  - app-shell
critical_path: false
size: M
design:
  - 07-links-and-naming.md
  - 08-performance-and-observability.md
  - 20-core-loop.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Wire the Wave M4-D lazy feature flag (`?flags=lore-decoder`) inside `apps/web/src/flags/lore-decoder.ts` and `apps/web/src/lore-decoder/**` so players visiting any ring with `?flags=lore-decoder` immediately hydrate the ring's seed-deterministic culture glyphs, historical timeline, and nearby site inscriptions from live `@arcward/worldgen` (`worldgen-lore`, `#1282`), study inscriptions via surveys or the Script Decoder UI (`#1297` `SCRIPT_DECODER_EVENT` / `SCRIPT_DECODER_READY_EVENT` / `SCRIPT_DECODER_ACTION_EVENT`) to progressively decode all 24 builder concepts, persist progress privately per ring, and swap seamlessly on `app.onRingChange` with zero default-bundle or off-flag CPU impact.

## Consumes

- From `@arcward/core` (existing, zero changes): `deltaPosS`, `fromAbsS`, `RingPos`, `RingSpec`, `TILE_BASE_M`.
- From `@arcward/worldgen` (`worldgen-lore`, merged on `main`): `LORE_CONCEPT_IDS`, `decodeInscription`, `featuresNear`, `generateRingHistory`, `generateSiteInscription`, `ringContext`.
- From `@arcward/ringspec` (existing): `ringKey`.
- From `@arcward/obs` (existing): `obs.event` (low-frequency study/decode lifecycle events only; never per-tick or raw coordinates).
- From `@arcward/ui` (`ui-script-decoder` `#1297` / PR `#1314`, staged locally until `#1314` merges onto `main`): `SCRIPT_DECODER_EVENT`, `SCRIPT_DECODER_READY_EVENT`, `SCRIPT_DECODER_ACTION_EVENT`, `ScriptDecoderPanelDetail`, `ScriptDecoderActionDetail`.
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- `apps/web/src/flags/lore-decoder.ts`: auto-discovered `FeatureFlag` (`LORE_DECODER_FLAG = 'lore-decoder'`, `task: 'web-lore-decoder-flag'`) dynamically importing `../lore-decoder/boot.ts` strictly inside `apply(app)` when `app.spec` is present.
- `apps/web/src/lore-decoder/types.ts`: UI event/payload contract matching `ui-script-decoder` (`#1297`) + render inscription sync event (`LORE_INSCRIPTIONS_EVENT`).
- `apps/web/src/lore-decoder/store.ts`: private per-ring persistent concept sightings & decoded-word store (`localStorage` + safe in-memory fallback).
- `apps/web/src/lore-decoder/boot.ts`: `attachLoreDecoder(app, opts)` + `shouldIgnoreLoreHotkey` (`Shift+L`, strictly avoiding collision with `KeyL` thermal HUD and guarded against editable inputs, `dialog[open]`, and `.aw-clean`).

## Steps

1. Write unit & performance tests first (`apps/web/src/flags/lore-decoder.test.ts` and `apps/web/src/lore-decoder/boot.test.ts`):
   - Flag registration & lazy import dormancy when `app.spec` is undefined or torn down early.
   - Live `@arcward/worldgen` hydration (`generateRingHistory`, `generateSiteInscription`, `decodeInscription`), `SCRIPT_DECODER_READY_EVENT` late-mount replay, and `'study-inscription'` / `'select-concept'` / `'close'` actions progressively unlocking vocabulary words & persisting per-ring state.
   - `app.onRingChange` ring-swap isolation and re-hydration.
   - `Shift+L` hotkey guard (`shouldIgnoreLoreHotkey`) rejecting unshifted `KeyL`, modifiers, repeats, inputs, open dialogs, and Clean View (`.aw-clean`).
   - `measureBudget` CPU check (`refreshNow()` `< 0.5 ms` real / `< 5.0 ms` CI 10x cap).
2. Implement `apps/web/src/lore-decoder/{types,store,boot}.ts` and `apps/web/src/flags/lore-decoder.ts`.
3. Verify `node tools/check/src/cli.ts`, `@arcward/web` `typecheck`, `lint`, Node test suite, and Vite production build (`dist/` chunk stays separate from default bundle).

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, `@arcward/web` `typecheck`, `lint`, and all Node tests pass.
- Production Vite bundle splits `lore-decoder/boot` cleanly into its own lazy async chunk (`0` bytes in default page entry).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, or `apps/web/src/app.ts`.
- Logged in `docs/log/2026-12-09-web-lore-decoder-flag.md`.

## Out of scope

- Builders' script SVG panel DOM rendering (owned by `ui-script-decoder`, `#1297` / PR `#1314`).
- GPU builders' glyph-inscription OBB decal pass (owned by `render-inscriptions`, `#1347`).
