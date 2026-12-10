# 2026-12-10 — Web Building v5: Option B Overflow/Case/NaN Fix, Store Cap, Bridge TypedArray & Mobile Tap Targets (`apps/web/src/building/**`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-building-v5-optionb-store-bridge`
- **Scope (`9` files):** `apps/web/src/building/{enclosure.ts,biome-hints.ts,store.ts,render-bridge.ts,boot.ts,enclosure.test.ts,render-bridge.test.ts,building-v3.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/sim/`, `packages/render/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **O'Neill Option B Normalization, Cap & Overflow-Safe Multi-Tile Wrap (`enclosure.ts`):**
   - Exported `wrapBuildingAbsS(pos, circumferenceM)` avoiding `absS(pos)` overflow at extreme `ts0 = 1e305`, used in `classifyBuildingOptionBStrip` and `isBuildingPosOnOptionBWindow`.
   - Normalized trimmed case-insensitive `'oneill-banded-v1'` and non-finite/`NaN` `bands` on `ends === 'caps'` to `6` strips (`3L+3W`), while preserving explicit Option A (`bands < 2 -> 0`) and capping strip counts at `24` (`12` pairs).
2. **Case-Insensitive 26-Generator Biome Hints (`biome-hints.ts`):**
   - Lowercased trimmed generator IDs in `hasCuratedBuildingBiomeHint` and `resolveBuildingBiomeMaterialHint` so uppercase/mixed-case generator slugs resolve cleanly against all 26 curated architectural palettes.
3. **Store Pre-Parse UTF-8 Byte Cap & Own-Property Sanitization (`store.ts`):**
   - Exported `MAX_BUILDING_SAVE_BYTES = 262_144` enforcing UTF-16 length + UTF-8 byte-length rejection BEFORE `JSON.parse` in `createBrowserBuildingStore.load()`.
   - Enforced `Object.hasOwn` across every field in `sanitizePart` and `sanitizeBuildingRecord`.
4. **Render-Bridge TypedArray & Own-Property Boundary Hardening (`render-bridge.ts`):**
   - Hardened `isValidBatchPayload` to require `!Array.isArray`, `Object.hasOwn`, and `ArrayBuffer.isView(...)` on all 12 SoA buffers (blocking spoofed `{ length: N }` objects).
   - Enforced `!Array.isArray` + `Object.hasOwn` on `isBuildingRenderPortMessage` and `onPortMessage`, and added `safeRingKey` + `Array.isArray(passes)` guards in `onRing`/`onPasses`.
5. **Boot Load Glass-Bay Exclusion, 4-Selector Clean View, Action Guards & Mobile Tap Targets (`boot.ts`):**
   - Filtered any legacy persisted Option B glass-bay parts out on `loadForRing`, added `.aw-clean` 4th Clean View selector parity to `isBuildingCleanViewActive` & `BUILDING_V3_CSS`, added `min-height: 44px` mobile tap targets on `.aw-bld-v4-preset`/`.aw-bld-v4-undo` under `@media (max-width: 640px)`, and hardened `onAction` with `!Array.isArray` + `Object.hasOwn`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/building`: `12 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/building/ src/skeleton/bundle-diet.test.ts`: `4/4 files, 23/23 PASS` (`packNow(512): 0.0233 ms`, `evaluateBuildingEnclosure(32): 0.0016 ms`, `send(64): 0.0059 ms`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/building/building-v3.browser.test.ts src/building/render-bridge.browser.test.ts`: `2/2 files, 3/3 PASS (30 ms + 23 ms)` (verified `390×844` mobile `>= 44 px` tap target)
- `./node_modules/.bin/vite build apps/web`: `PASS` (`2,169` modules)
