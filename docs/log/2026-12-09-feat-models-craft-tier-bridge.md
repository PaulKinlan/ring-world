# 2026-12-09 — Wire `CraftPass.setExternalModelTier` & Harden `apps/web/src/models/` Bridge, Boot & Tile Cache

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Refs:** #1116 (builds on #1821 `CraftPass.setExternalModelTier`)
- **Branch:** `antigravity/feat-models-craft-tier-bridge`

## Summary of Changes

Strictly scoped to `apps/web/src/models/{render-bridge.ts,boot.ts,tile-cache.ts,render-bridge.test.ts}` (100% disjoint from `packer.ts`/`packer.test.ts`):

1. **`apps/web/src/models/render-bridge.ts`**
   - Wired duck-typed `CraftExternalModelPassTaker` (`setExternalModelTier(tier, active)`) detection into `attachModelsRenderBridge()`: whenever `ModelPass` is present in `passes` and the loaded `ModelManifest` includes `CRAFT_MODEL_IDS[tier]` (`'craft/personal-ship'` / `'craft/flycycle'`), the bridge calls `craftPass.setExternalModelTier(tier, true)` so procedural 2D craft silhouettes cleanly give way to 3D hulls under `?flags=models,craft` while keeping boost plumes, Mach shimmer, skim trails, and wakes active.
   - Replays both manifest and `CraftPass` external-model tier flags on GPU device recovery (`onPasses()`), preserves them across ring-scoped clears (`clear(ringKey)`), and resets them back to `false` on unscoped teardown `clear()` or whenever no `ModelPass` is present in the pipeline.
   - Deduplicated `bindPort(port)` (`if (activePort === port) return;`), isolated port teardown/start, guarded `ringKey()` throws in `onRing()`/`onPasses()`, and replaced int32-truncating `count | 0` with finite safe-integer `clampSafeCount()`.
2. **`apps/web/src/models/boot.ts`**
   - Updated `onRingChange()` to capture `prevRingKey` and call ring-scoped `sender?.clear(prevRingKey)` (preserving the loaded manifest and `CraftPass` external-model state across ring switches), while `stop()` still sends unscoped `sender?.clear()` to restore procedural craft silhouettes.
   - Sanitized `maxInstances`/`fadeStartM`/`maxDistM`/`baseUrl`, guarded non-finite camera poses and throwing `ringKey()`, attached `.catch()` to `loadManifestFn()` so rejecting loaders never produce unhandled rejections, and isolated every teardown step in `stop()`.
3. **`apps/web/src/models/tile-cache.ts`**
   - Sanitized `tileLevel`/`maxTiles`/`radiusM`, guarded degenerate `spec` (`circumferenceM <= 0`, `widthM <= 0`) and non-finite `camera` inputs, and isolated throwing `ringKey()`, `query()`, and `nowMs()` calls.
4. **Tests (`apps/web/src/models/render-bridge.test.ts`)**
   - Added end-to-end tests against the real `CraftPass` discovered via `discoverPasses()` from `@arcward/render`, covering manifest activation, device-recovery replay, ring-switch preservation, missing-`ModelPass` fallback, `stop()` restoration, duplicate `bindPort()`, int32-overflow counts, rejecting manifest loads, and `ModelSiteTileCache` guards.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check apps/web/src/models/render-bridge.ts apps/web/src/models/boot.ts apps/web/src/models/tile-cache.ts apps/web/src/models/render-bridge.test.ts`: PASS (`4` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` & `tsc -p tsconfig.node.json --noEmit`: PASS
- `pnpm --filter @arcward/web exec vite build`: PASS (`812 ms`)
- `pnpm --filter @arcward/web exec vitest run --project node src/models/render-bridge.test.ts src/models/packer.test.ts`: **2/2 files, 10/10 tests PASS** (`722 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/models.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`539 ms`, `1.89 s` total)
