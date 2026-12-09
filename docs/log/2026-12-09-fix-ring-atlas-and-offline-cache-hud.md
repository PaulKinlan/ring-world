# Fix HUD overlaps on `?flags=ring-atlas` & `?flags=offline-cache`

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-ring-atlas-and-offline-cache-hud`

## What I Found (Live Chrome Apple Metal 3 Audit)
During the Wave 600 live Chrome Apple Metal 3 HUD audit on `origin/main` (`7c04e07a`) at `1440×900`:
1. **`?flags=ring-atlas` (`apps/web/src/ring-atlas/boot.ts`):** `.aw-atlas-trigger` at `left: 14px; top: 64px` sat directly on top of the top-left `RING` picker's ring name and class selector (`155×32 px` overlap).
2. **`?flags=offline-cache` (`apps/web/src/offline-cache/boot.ts`):** `.aw-oc-host` at `left: 12px; bottom: 112px` sat directly on top of the bottom-left `TIME` panel (`148×36 px` closed / `313×100 px` open).

## What I Changed
- `apps/web/src/ring-atlas/boot.ts`: moved `.aw-atlas-trigger` centered directly beneath `COMPASS` (`top: 60px; left: 50%; transform: translateX(-50%);`).
- `apps/web/src/offline-cache/boot.ts`: moved `.aw-oc-host` centered at bottom-center (`left:50%;bottom:14px;transform:translateX(-50%);align-items:center;`), clearing `TIME`, `Walk | Fly`, `PRIVACY`, `PERFORMANCE`, and `ring-atlas` simultaneously.
- Pinned layout assertions in `apps/web/src/ring-atlas/ring-atlas.browser.test.ts` and `apps/web/src/offline-cache/offline-cache.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check`: PASS (`0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/web` Node Vitest (`ring-atlas.test.ts`, `offline-cache.test.ts`): PASS
- Live Chrome Apple Metal 3 (`1440×900`, `?flags=ring-atlas,offline-cache`, inspected by eye): `err: 0`, `closed: overlaps: []`, `ocOpen: overlaps: []`, `raOpen: escClosed: true`.
