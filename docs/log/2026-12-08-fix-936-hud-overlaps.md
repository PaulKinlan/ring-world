# 2026-12-08 — fix-936-hud-overlaps

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Issue:** #936 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-936-hud-overlaps`

## Live Apple Metal 3 Shakeout Summary

Ran a live Chrome Apple Metal 3 (`1280×720`, `quality=high`) shakeout across all four newly-merged M2 features (`?flags=craft`, `?flags=audio-soundscape`, `?flags=sky-living-artefact-signals`, `?flags=postcard` + `/_/og/card.png`):
- **Console / page / WebGPU / network errors:** `0` across all individual and combined scenarios.
- **Craft (`?flags=craft`):** `CraftPass` live Flycycle cowl & Ship canopy trim render cleanly (`gpu.craft = 0.62 ms`), Foot/Suit/Flycycle/Ship switching works.
- **Audio Soundscape (`?flags=audio-soundscape`):** `AudioContext` stays uncreated (`0`) until first user gesture; `Captions: On` mounts cleanly with zero AudioWorklet errors.
- **Sky Living-Artefact Signals (`?flags=sky-living-artefact-signals`):** Clean across multiple ring slugs (`amber-hollow`, `iron-shroud`, `broken-arch`, `rust-ring`, `cinder-span`, `dead-star`, `fracture-belt`), `0` errors.
- **Postcard (`?flags=postcard`):** `KeyP` captures a valid `1280×720` PNG (`460 KB`) with embedded `tEXt` metadata (`Arcward-URL`, `Source`, `Software`, `Title`, `Description`) verified via `readPostcardPngMetadata`.
- **OG Card (`/_/og/card.png`):** Returns `200 image/png` (`1200×630`, `19.7 KB`, `public, max-age=86400, immutable`), `HEAD 200`, `POST 405`. Spotted arbitrary `?class=` string rendering into the PNG (`NONEXISTENT RING`) and handed off to `@testkit-fix` (whose audit owns `apps/collector/src/og/**`).

## What changed

Fixed four live HUD layout overlap defects caught visually in the Metal 3 screenshots plus one lazy-import rejection guard:

1. **Dynamic `Postcard` pill alignment (`apps/web/src/postcard/overlay.ts`)**
   - Replaced hardcoded `right: 112px` (which overlapped `Share | Saved` after Atlas widened `.aw-p-share`) with dynamic right-offset alignment (`8px` left of `#arcward-ui .aw-p-share`, updated via `ResizeObserver` + `resize` + `syncVisibility`, cleaned up in `dispose()`) and widened fallback to `right: 184px`.
2. **Scrollable capped Performance HUD (`packages/ui/src/style.ts`)**
   - Added `max-height` + `overflow-y: auto; overscroll-behavior: contain` to `.aw-panel.aw-p-perf-hud`, adapting cleanly via `:has(...)` when `.aw-p-craft`, `.aw-craft-instruments`, and/or `.aw-privacy-card` are visible so `.aw-top-right` never collides with `.aw-bottom-right` at `1280×720`.
3. **Pointer-lock hint below Compass (`packages/ui/src/style.ts`)**
   - Added `.aw-ui:has(.aw-p-compass:not([hidden])) .aw-lock-hint { top: 64px; }` so `Tab for cursor · Hold Alt to peek · Esc to exit` no longer covers the upper half of the compass.
4. **Bottom-center toast above Audio Captions (`packages/ui/src/style.ts`)**
   - Added `.aw-ui:has(.aw-p-audio-captions:not([hidden])) .aw-toast { bottom: 64px; }` so toasts (`Craft: Flycycle`, `Link copied`, etc.) clear the directional captions strip cleanly.
5. **Craft flag lazy-import rejection recovery (`apps/web/src/flags/craft.ts`)**
   - Cleared cached `ctrlPromise` on dynamic import failure (identity-guarded) and logged via `obs.error(err, { source: 'craft-flag' })` so transient failures neither permanently poison `?flags=craft` nor trigger unhandled rejections.

## Verification

- `pnpm --filter @arcward/ui typecheck` & `lint` (`87` files): PASS
- `pnpm --filter @arcward/web typecheck` & `lint` (`166` files): PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` Chromium browser tests (`layout-overlap`, `panels/craft`, `mount`): **3/3** files, **29/29** tests PASS (`ui active perf-hud: 0.0021 ms/frame`, `craft panel: 0.017 ms`)
- `@arcward/web` Chromium browser tests (`postcard`, `flags/craft`): **2/2** files, **10/10** tests PASS
- Live Chrome Apple Metal 3 visual re-verification (`1280×720`, `?flags=craft,audio-soundscape,postcard`): visually confirmed zero overlap on `Postcard` vs `Share | Saved`, `Performance` HUD vs expanded `Craft` + `Privacy`, and `Craft: Flycycle` toast vs `Captions: On`.
