# 2026-12-10 — M5 Modular Shelter & Workbench Placement v2: Option B Glass Guard, Live Enclosure & Hearth Warmth Bridge (`?flags=building`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-m5-building-enclosure-v2`

## Summary

Strictly inside `apps/web/src/building/{enclosure,enclosure.test,types,boot,render-bridge.browser.test}.ts` (zero edits to `apps/web/src/flags/building.ts`, `packages/core`, `packages/render/src/building/`, or `pnpm-lock.yaml`; cold-boot-diet safe):

1. **O'Neill Option B Glass-Window Placement Guard (`enclosure.ts`, `boot.ts`):**
   - `resolveBuildingOptionBStripCount` & `isBuildingPosOnOptionBWindow` normalize even (`bands: 6`) and odd (`bands: 3`) Option B cylinders (`3L+3W`, with `1.5%` strip-seam margin) and block shelter foundations/walls/beacons over recessed glass strips in both `validateBuildingPlacement()` (HUD readiness) and `placePartAt()` (clear status feedback).
2. **Live Shelter Enclosure & Hearth Warmth Bridge (`BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure'`):**
   - `evaluateBuildingEnclosure()` computes local modular shelter enclosure (`0..1`), dominant structural material (`stone | timber | composite`), `hasBeacon`, `hearthWarmth` (`0..1`), and `distanceToShelterM` within `14 m`, emitting `arcward:building-enclosure` on placement, removal, ring swap, and teardown (`active: false, enclosure: 0`) so M5 `?flags=survival` warmth and `@arcward/audio` `shelter-hearth` react automatically.
3. **Capture-Phase `Escape` Guard & `1440×900` Chromium Verification (`boot.ts`, `render-bridge.browser.test.ts`):**
   - Added `shouldCloseBuildingOnEscape` guarding IME (`isComposing` / `keyCode === 229`), modifiers, repeat, foreign modals, and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`), plus `await page.viewport(1440, 900)` + enclosure & Escape assertions in `render-bridge.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check apps/web/src/building/`: **10 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`building/boot`, `building/enclosure`, `building/render-bridge`, `skeleton/bundle-diet`): **4/4 files, 18/18 PASS (`evaluateBuildingEnclosure(32) = 0.0017 ms/call`, `29×` under `0.05 ms` budget)**
- `vite build apps/web`: **PASS (`1,880` modules, `1.98 s`)**
