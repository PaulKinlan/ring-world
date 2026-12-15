# 2026-12-15: Lazy `@arcward/worldgen` in the render worker (#6538)

- **Issue:** #6538 (Refs #5374)
- **Branch:** `antigravity/perf-6538-lazy-render-worldgen`

## Problem
`apps/web/src/workers/render-boot.ts` statically imports `integration/worldgen-link.ts`, which statically imports `@arcward/worldgen` plus `ring-biosphere.ts` and `seed-carrying/arch-groves.ts`. The render worker's Frame-1 static closure therefore carries the `layers`, `worldgen-shared` and `worldgen-optin-shared` chunks plus inlined worldgen code (427.8 KiB gz closure on `20b60d74a`).

## Work in progress
