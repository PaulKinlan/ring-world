# 2026-12-09 — Fix #1081: Grounded linear PBR terrain material albedos & province palettes

**Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #1081 (Priority #0 Visual Realism)
**Branch:** `antigravity/fix-1081-content-pbr-palettes`

## Problem

Base material albedos in `packages/content/src/materials/*.json` and additive `paletteOffsets` in `packages/content/src/province-styles/*.json` sat above physically grounded linear PBR reflectances:

- `grass` `[0.10, 0.28, 0.06]` plus `bloom-downs` / `needle-sea` offsets pushed linear green to `0.40–0.43`, rendering daylight meadows as neon pastel lime (`#73b24f`–`#85c44f`) under ACES filmic tonemapping.
- `rock` `[0.22, 0.20, 0.19]` smeared exposed cliff faces into pale neutral clay instead of weathered basalt/slate.
- `sand` `[0.55, 0.45, 0.30]` plus `stillwater-pans` offsets reached `[0.90, 0.75, 0.62]`, blowing out dry flats and beaches.
- `snow` `[0.85, 0.88, 0.92]` clipped to flat white across sunlit ridges in ACES highlights.

## What changed

1. **Base terrain materials (`packages/content/src/materials/{grass,rock,sand,snow}.json`):**
   - `grass`: `[0.10, 0.28, 0.06]` -> `[0.068, 0.145, 0.042]` (deep chlorophyll olive-emerald)
   - `rock`: `[0.22, 0.20, 0.19]` -> `[0.145, 0.132, 0.12]` (grounded weathered slate/basalt)
   - `sand`: `[0.55, 0.45, 0.30]` -> `[0.38, 0.305, 0.20]` (warm natural mineral sand/ochre)
   - `snow`: `[0.85, 0.88, 0.92]` -> `[0.68, 0.72, 0.78]` (preserves sunlit ridge relief under ACES)
2. **Province style palette offsets (`packages/content/src/province-styles/*.json`):**
   - Proportionally recalibrated additive `paletteOffsets` across all 6 province styles (`banded-reach`, `bloom-downs`, `blue-shelf`, `needle-sea`, `redwold`, `stillwater-pans`) to preserve each province's distinct regional identity within grounded linear PBR ranges.
3. **Regression guard (`packages/content/src/content.test.ts`):**
   - Added a unit test verifying physically grounded linear PBR bounds on both base terrain materials and province-shifted effective albedos (`grass G <= 0.25`, `rock max <= 0.35`, `sand max <= 0.65`, `snow max <= 0.85`).
4. **Expected downstream albedo golden & reference-view updates:**
   - Updated albedo-only hashes in `packages/worldgen/golden/1-dev/overview.json` (`heights` hashes are 100% unchanged across all 5 presets), `packages/worldgen/src/overview/plants/plants.test.ts`, and `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`.
   - Regenerated the 3 `@arcward/render` Chromium WebGPU golden frames whose terrain material lookup uses `DEFAULT_TERRAIN_MATERIALS` from `@arcward/content`: `packages/render/src/terrain/__golden__/terrain-128x72.json`, `packages/render/src/groundcover/__golden__/groundcover-128x72.json`, and `packages/render/src/waterfalls/__golden__/waterfalls-128x72.json`.
   - Regenerated the 4 committed reference-view visual baselines (`ref-first-light`, `ref-from-the-ridge`, `ref-into-the-star`, `ref-long-dusk`) in `tools/bench/visual/baselines/{software,hardware}/` and `manifest.json` on Apple Metal 3.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/content`: `typecheck`, `lint` (`64` files), `test` (**4/4 files, 46/46 tests**) PASS
- `@arcward/worldgen`: `typecheck`, `lint` (`133` files), updated golden Node tests (**3/3 files, 20/20 tests**) + full Node suite PASS
- `@arcward/ringspec`: Node suite (**3/3 files, 29/29 tests**) PASS
- `@arcward/render`: full Node suite (**35/35 files, 222/222 tests**) PASS
- `@arcward/web`: non-dev-server Node suite (**48/48 files, 261/261 tests**) PASS
- Real Apple Metal 3 visual verification:
  - Before baseline update: intentional terrain albedo shift on `ref-first-light` (`35.77%`), `ref-from-the-ridge` (`4.26%`), `ref-into-the-star` (`38.35%`); `ref-long-dusk` (`0.52%`) — inspected rendered PNGs directly confirming rich olive-emerald hills and warm grounded beaches.
  - After baseline update: `node tools/bench/visual/cli.ts --hardware` & `pnpm --filter @arcward/tool-bench exec vitest run visual/visual.test.ts` PASS (4/4 views).
