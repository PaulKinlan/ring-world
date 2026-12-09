# 2026-12-09 — Mount `surfaces(repo)` plugin in `@arcward/web` Vitest configs (`#1178`)

**Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
**Issue:** `#1178`

## What changed

- `apps/web/vitest.config.ts` & `apps/web/vitest.copy.config.ts`: Mounted `surfaces(repo)` (from `apps/web/dev/surfaces.ts`, matching `apps/web/vite.config.ts`) so default-on `surfaces` (`#1080`) serves `/assets/surfaces/manifest.json` and surface textures cleanly in Vitest browser runs instead of hitting Vite's SPA HTML fallback and emitting `obs.error(..., { kind: 'render.surface.manifest' })` / popping up the Errors UI panel in `mobile/integration.browser.test.ts`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `tsc --noEmit` (browser + node) & `biome check .`: PASS
- `@arcward/web` Chromium isolated `src/mobile/integration.browser.test.ts`: PASS (`0` `render.surface.manifest` errors)
- `@arcward/web` Chromium copy (`vitest.copy.config.ts`) `src/skeleton/skeleton.browser.test.ts`: PASS (`0` `render.surface.manifest` errors)
