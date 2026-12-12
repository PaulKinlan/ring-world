---
id: web-lore-approach-whispers
title: "Surface Builders' lore inscriptions and quiet approach whispers near ruins and monoliths"
milestone: M3
wave: 31
package: apps/web
owns:
  - apps/web/src/lore-decoder/**
depends_on: [worldgen-lore, worldgen-model-sites, web-lore-decoder-flag]
critical_path: false
size: S
design: [28-lore-and-discovery.md, 30-accessibility.md, 31-onboarding.md]
---

## Goal

Ensure `apps/web/src/lore-decoder/` anchors carved Builder inscriptions directly onto nearby `modelSitesFor` ruins/stations (instead of relying only on 4 arbitrary local coordinate offsets + terrain `featuresNear`) and whispers a calm, non-blocking inscription line (`arcward:lore-whisper` + polite `[role="status"]` notice) when the player physically approaches within `45 m` of an unstudied site, automatically unlocking that site's first glyph without forcing the `Shift+L` modal dialog open.

## Consumes

- `modelSitesFor`, `MODEL_SITE_TILE_LEVEL`, `featuresNear`, `generateRingHistory`, `generateSiteInscription`, `decodeInscription`, `heightAt` (`@arcward/worldgen`)
- `createLoreInscriptionsSender` / `InscriptionPass` bridge (`apps/web/src/lore-decoder/render-bridge.ts`)
- `SCRIPT_DECODER_EVENT`, `LORE_INSCRIPTIONS_EVENT` (`@arcward/ui`)

## Produces

- `LORE_WHISPER_EVENT = 'arcward:lore-whisper'` and `LoreWhisperDetail` (`siteId`, `ringLabel`, `decodedLine`, `newlyDecodedCount`, `decodedTotal`, `totalConcepts`) exported from `apps/web/src/lore-decoder/boot.ts`
- Model-site-anchored `SiteInscription` generation in `scanSiteInscriptions` (`apps/web/src/lore-decoder/boot.ts`)
- Non-blocking rate-limited proximity trigger (`LORE_WHISPER_RANGE_M = 45`, `>= 8 s` cooldown between whispers, `.aw-clean` and `prefers-reduced-motion` compliant)

## Steps

1. Write unit/browser tests first in `apps/web/src/lore-decoder/boot.test.ts` covering: anchoring inscriptions onto `modelSitesFor` ruin/station coordinates, emitting `arcward:lore-whisper` + calling `studyInscription` once when approaching within `45 m`, cooldown/dedupe (no repeated spam on subsequent ticks), Option B window exclusion, and zero modal popups or `.aw-clean` leaks.
2. Extend `scanSiteInscriptions` in `apps/web/src/lore-decoder/boot.ts` to query adjacent `MODEL_SITE_TILE_LEVEL` (`256 m`) cells via `modelSitesFor(ctx, key)` (capped cleanly within `MAX_RENDER_INSCRIPTIONS = 64`), snapping 3D inscription glyphs beside visible ruins/stations.
3. Add a proximity check in `refreshNow` / position polling (`<= 45 m` from any unstudied `localInscriptions` entry) that calls `studyInscription(site.siteId)` and renders a calm 1-line translucent whisper pill (`aria-live="polite"`, auto-fades cleanly after `6 s`, respects `.aw-clean` and `reduced-motion`), hinting subtly at `Shift+L` once on first discovery.
4. Check `apps/web/src/flags/clean-view-coverage.test.ts` and `hud-z-ladder` / `no-innerhtml` rules.

## Definition of done

- `apps/web/src/lore-decoder/boot.test.ts` and `render-bridge.test.ts` pass including all new proximity whisper & `modelSitesFor` anchor tests.
- `pnpm check --strict` passes cleanly (`0` `innerHTML`, `0` HUD overlaps at `1440×900` and `390×844`).
- Logged in `docs/log/`.

## Out of scope

- Changing `packages/render/src/inscriptions/` shader rendering (`InscriptionPass` consumes the existing `MessagePort` items).
- Changing default flag wiring in `apps/web/src/skeleton/wire.ts` (`web-quiet-wonder-core-graduation`).
