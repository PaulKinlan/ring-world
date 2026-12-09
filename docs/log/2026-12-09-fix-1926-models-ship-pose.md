# 2026-12-09 — Fix #1926: Align & Un-Occlude Mounted 3D Craft Models (`?flags=models,craft`)

**Tool / model:** Antigravity (`gemini-4-neon`), `visual-qa`
**Issue:** #1926 (found live on Chrome Apple Metal 3 during Wave 17 `?flags=models` showcase)

## What was broken
Live Chrome Apple Metal 3 visual verification of `demos/models/README.md` with `?flags=models,craft` revealed that clicking **Ship** occluded ~95% of the viewport with the dark opaque interior wall of `personal-ship.2e637171.glb`. Two bugs compounded inside `apps/web/src/models/packer.ts`:
1. **90-degree heading mismatch:** `packages/render/src/models/model.wgsl.ts` (`modelToLocal`) maps model `+z -> +s` (forward) and `+x -> +u` (starboard), whereas `tools/models/generate/personal-ship.ts` builds the nose along `+x` (`boundsM.x in [-4.5, +4.5]`) and starboard along `-z` (`boundsM.z in [-3.1, +3.1]`). Passing `yaw = cam.yawRad` placed the ship 90° sideways across the camera.
2. **Camera buried inside the closed opaque hull:** `appendCraftModelInstance()` defaulted `localOffsetM` to `[0, 0, -1.2]` in camera-relative `(s, u, h)` coordinates, placing the camera origin `(0, 0, 0)` directly inside the `2.7 m`-tall opaque exterior hull and canopy.

## What changed
- **`apps/web/src/models/packer.ts`**:
  - Added exported `CRAFT_MODEL_PLACEMENT` (`forwardM`, `upM`, `yawOffsetRad`) per craft tier (`ship`: `{ forwardM: 11.0, upM: -2.8, yawOffsetRad: -Math.PI / 2 }`; `flycycle`: `{ forwardM: 5.5, upM: -1.6, yawOffsetRad: -Math.PI / 2 }`).
  - Updated `appendCraftModelInstance()` to apply `yawOffsetRad` (with optional `craft.yawOffsetRad` override) and compute camera-forward chase placement `(forwardM * cos(yaw), forwardM * sin(yaw), upM)` whenever `localOffsetM` is not explicitly overridden, keeping finite guards on all components.
- **`apps/web/src/models/packer.test.ts`**:
  - Updated existing craft-append expectations and added a dedicated `#1926` regression test mirroring `modelToLocal` across 4 headings (`0`, `0.7`, `π/2`, `-1.25`) to prove the nose aligns with camera forward, starboard aligns with camera right, and the ship bounding box stays strictly ahead and below eye level with zero occlusion.

## Verification
- **Live Chrome Apple Metal 3 (`1440×900 high`, `channel: 'chromium'`, `--use-angle=metal`):**
  - Re-captured `velvet-ridge` (grounded & airborne at `24 m AGL`) and `kulnon-berosrus` with `?flags=models,craft` + `Ship` mounted: `0` errors; full 9 m Swept Delta Cruiser silhouette (swept delta wings, canted winglets, twin tail finlets, rear fluted thruster bell, landing skids, real ground shadow) flies cleanly ahead of the camera facing straight forward with 0% horizon/ruin occlusion.
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` & `tsc -p tsconfig.node.json --noEmit`: PASS
- `pnpm --filter @arcward/web exec biome check src/models/`: PASS
- `pnpm --filter @arcward/web exec vite build`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/models/packer.test.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/models.browser.test.ts`: PASS
