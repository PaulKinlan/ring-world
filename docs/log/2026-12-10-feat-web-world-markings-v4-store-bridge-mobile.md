# 2026-12-10 — Web World Markings v4: Store Race/Cap, MessagePort Sanitization & Mobile Yield Fix (`apps/web/src/world-markings/**`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-world-markings-v4-store-bridge-mobile`
- **Scope (`9` files):** `apps/web/src/world-markings/{store.ts,render-bridge.ts,wayfinding.ts,boot.ts,store.test.ts,render-bridge.test.ts,wayfinding.test.ts,wayfinding.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/sim/`, `packages/render/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Store Stale-Load Race Fix, Pre-Parse UTF-8 Byte Cap & IDB Own-Property Unwrap (`store.ts`):**
   - Re-checks `pending.get(ringKey) ?? inFlightSnapshots.get(ringKey)` after async OPFS read/validation and after async IDB `get()`/validation so a concurrent `save(newer)` is never clobbered by a slower in-flight `load()`.
   - Exported `MAX_MARKING_SNAPSHOT_BYTES = 262_144` enforcing pre-`JSON.parse` UTF-16 length + UTF-8 byte-length rejection (`reason: 'invalid-snapshot'`).
   - Hardened IDB wrapper unwrap from `'snapshot' in raw` to `!Array.isArray(raw) && Object.hasOwn(raw, 'snapshot')`.
2. **MessagePort Boundary Sanitization & Own-Property Guards (`render-bridge.ts`):**
   - Exported `MAX_WORLD_MARKING_RENDER_ITEMS = 64` and `sanitizeWorldMarkingRenderItems(raw, maxItems)` validating own finite `pos` (`Object.hasOwn`), unit-normalized finite `normal`/`tangent`, closed 16-stamp & 6-pigment vocabulary sets, bounded `id` (`<= 64` chars), clamped `radiusM` (`[0.1, 2.5]`) & `weathering` (`[0, 1]`), and boolean `sheltered` — applied on both `createWorldMarkingsSender.send` and `onPortMessage`.
   - Enforced `Object.hasOwn` on `isWorldMarkingsPortMessage` and `onPortMessage` (`type`, `ringKey`, `items`) while keeping `@arcward/render` strictly type-only (`0` entry-bundle bytes added).
3. **Mobile `390×844` Dialog Yield Precedence, `box-sizing: border-box`, Tap Targets & Strip Cap (`wayfinding.ts`):**
   - Moved `@media (max-width: 600px), (max-height: 560px)` base dialog clamp BEFORE the `:where(body:has(...))` caption/toast/O'Neill/First-Light dialog height yield rules so active HUD yields are no longer overridden back to `calc(100dvh - 140px)` on mobile viewports; added `box-sizing: border-box` on `dialog.aw-markings-dialog` and `min-height: 44px` mobile tap targets on `.aw-markings-guide-btn`.
   - Capped `resolveMarkingsOptionBStripCount` at `<= 24` strips (`12` pairs max) matching sim/render parity.
4. **Action Prototype Safety, `lastPlaceTick` Finiteness & Option B Glass-Bay Decal Filtering (`boot.ts`):**
   - Hardened `onAction` (`WORLD_MARKINGS_ACTION_EVENT`) with `Object.hasOwn` on `type`/`stampId`/`pigment`/`radiusM`/`rollDeg`, guarded `Number.isFinite(tick)` before updating `lastPlaceTick`, and filtered any legacy persisted Option B glass-bay markings out of `pushRenderDecals()`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/world-markings`: `8 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/world-markings/ src/skeleton/bundle-diet.test.ts`: `4/4 files, 21/21 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/world-markings/wayfinding.browser.test.ts`: `1/1 file, 1/1 PASS (51 ms)` (verified `390×844` mobile caption+toast yield shrinkage & `44 px` tap target)
- `./node_modules/.bin/vite build apps/web`: `PASS` (`2,167` modules)
