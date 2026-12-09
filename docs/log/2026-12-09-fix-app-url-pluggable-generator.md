# 2026-12-09 — Wire `?gen=<generator-id>` URL Parameter to `RingOverrides.generator` in `apps/web/src/app.ts`

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-app-url-pluggable-generator`
- **Files changed (`apps/web/src/app.ts`, `apps/web/src/app.test.ts` + log):**
  - `apps/web/src/app.ts`
  - `apps/web/src/app.test.ts`

## Critical Live Bug Found on Chrome Apple Metal 3 (`origin/main@6a10507c`)
While visually verifying the newly merged pluggable world generators (`archipelago-v1`, `canyon-rift-v1`, `#2581`), both `/r/kulnon-berosrus/ba-bil?gen=archipelago-v1` and `/r/kulnon-berosrus/ba-bil?gen=canyon-rift-v1` rendered pixel-identically to default `ring-v1`:
- `packages/ui/src/panels/world-lab/` builds URLs with `?gen=<id>` (e.g. `/r/amber?gen=archipelago-v1&flags=world-lab`).
- `packages/address/src/address.ts` parses `?gen=` into `address.gen`.
- `apps/web/src/app.ts` passed `address.overrides` to `buildRing()` without forwarding alphabetic pluggable generator IDs from `address.gen` into `overrides.generator`, so every open-ring pluggable generator launched via URL or World Lab silently rendered `ring-v1`.

## Fix
- `apps/web/src/app.ts`: When `address.overrides.generator === undefined` and `address.gen` matches a pluggable generator ID (`/^[a-z][a-z0-9-]*$/i`, distinguishing pluggable IDs like `archipelago-v1`/`canyon-rift-v1`/`alpine-fjord-v1`/`terraced-garden-v1`/`oneill-*-v1`/`ring-v1` from numeric schema versions like `1`/`1-dev`/`2`), forwards `generator: address.gen.toLowerCase()` into `buildRing()`. Strips redundant default `a.gen === 'ring-v1'` while preserving non-default pluggable IDs and numeric schema versions across `history.replaceState` and `addressFromView`. Zero new imports (cold-boot-diet safe).
- `apps/web/src/app.test.ts`: Added unit coverage proving `?gen=archipelago-v1` sets `app.spec.generator` + worker `setRing.spec.generator` + preserves `?gen=archipelago-v1` in URL, `?gen=ring-v1` strips default cleanly, and numeric `?gen=2` stays untouched.

## Verification
- `node tools/check/src/cli.ts`: PASS (`15/15`)
- `biome check apps/web/src/app.ts apps/web/src/app.test.ts`: PASS (`2` files, `0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors)
- `@arcward/web` Node Vitest (`src/app.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 13/13 PASS (`1.33 s`)**
- `vite build apps/web`: PASS (`1,520` modules, `1.28 s`)
- Live Chrome Apple Metal 3 Playwright visual proof (screenshots inspected by eye):
  - `/r/kulnon-berosrus/ba-bil?gen=archipelago-v1&t=0.36&alt=420&flags=fly`: renders unmistakable volcanic calderas, coral ring atolls & turquoise archipelago island arcs (`58–60 fps`, `0` errors, `0` overlaps, URL preserves `gen=archipelago-v1`).
  - `/r/kulnon-berosrus/ba-bil?gen=canyon-rift-v1&t=0.36&alt=420&flags=fly`: renders unmistakable flat-topped mesas & red-rock tectonic canyon gorges (`60 fps`, `0` errors, `0` overlaps, URL preserves `gen=canyon-rift-v1`).
