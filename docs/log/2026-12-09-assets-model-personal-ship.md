# 2026-12-09: Personal Ship Procedural 3D Model (`assets-model-personal-ship`, #1107)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`)
- **Task:** `docs/tasks/assets-model-personal-ship.md` (Wave 14, issue `#1107`, depends on `#1095` `contract-models`)
- **Branch:** `antigravity/assets-model-personal-ship`

## What changed

1. **Three silhouette options for Paul (`docs/questions/2026-12-09-personal-ship-silhouette.md` + `docs/questions/2026-12-09-personal-ship-silhouette/option-{a,b,c}-*.png`):**
   - Rendered three orthographic blueprint silhouette plates (Side Profile, Front Elevation, Top Plan with `1 m` engineering grid and `eyeOffsetM = 1.80 m` sightline) comparing:
     - **Option a) Swept Delta Cruiser (Recommended):** `9.0 m × 6.2 m × 2.7 m`, forward panoramic canopy matching `render-craft`'s chamfered struts (`packages/render/src/craft/craft.wgsl`), swept stub delta wings with canted winglets, single rear thruster bell, twin landing skids.
     - **Option b) Twin-Boom Explorer Surveyor:** `9.0 m × 6.6 m × 2.9 m`, wide cabin pod flanked by twin propulsion booms and high rear cross-wing bridge.
     - **Option c) Needle-Nose Chord Dart:** `9.4 m × 4.8 m × 2.5 m`, slender high-speed intercept hull with clipped stub fins and tri-skid legs.
   - Proceeded with Option a) per `docs/tasks/assets-model-personal-ship.md` Step 1.

2. **Procedural Personal Ship generator (`tools/models/generate/personal-ship.ts`):**
   - Self-contained generator with inline geometry helpers (`emitClosedSolid`, `addLoftedSolid`, `addMirroredLoftedSolid`, `addSweptTube`) — zero shared helper files, zero external dependencies, zero baked RGB colour.
   - Matches `packages/core/src/models.ts` (`#1095` / `contract-models`) coordinate convention: metres, right-handed, `+y` up (`+h`), `+x` forward (`+s`), `-z` starboard (`+u`), origin at the centre of the model's base (`minY = 0`), CCW outward triangles, one material ID per vertex (`0..4 < 8`).
   - Imports `MODEL_LIMITS`, `type ModelLimits`, and `type SourceMesh` directly from `@arcward/core` (temporary local mirror deleted after `PR #1089` merged onto `main`).
   - Builds nine watertight 2-manifold assemblies:
     1. Chined lifting-body main fuselage (`hull`, ventral `underside` heat-shield, `trim` nose/chine)
     2. Forward panoramic teardrop canopy (`glass`) framed around `eyeOffsetM = 1.80 m` with flush swept A-pillar ribs, cross-bows, and sill rails (`trim`)
     3. Swept stub delta wings (`hull` / `underside` / `trim` leading & trailing edges) + canted upturned winglets (`6.20 m` span)
     4. Twin shoulder intake nacelles with recessed dark scoops (`trim`) + aft lateral RCS nozzles (`thruster`)
     5. Twin canted dorsal tail finlets (`2.70 m` overall height)
     6. Watertight hollow fluted parabolic rear thruster bell (`thruster`) + gimbal collar (`trim`)
     7. Ventral heat-shield keel strake (`underside`)
     8. Twin articulated landing skids resting flat at `y = 0.00 m` + 4 diagonal oleo struts & shear braces (`trim` / `underside`)
     9. Dorsal spine fairing (`hull` / `trim`)

3. **Tests (`tools/models/generate/personal-ship.test.ts`):**
   - Verified TDD red (`3 failed | 1 passed`) against an empty stub before implementing `buildPersonalShip()`.
   - Verifies buffer lengths, finite positions/UVs, unit normals, triangle ceiling (`<= MODEL_LIMITS.craft.maxTrianglesPerLod[0]`), all 5 semantic material slots populated (`< 8`), strict closed 2-manifold topology on `f32`-quantized positions (`0` non-manifold edges, `0` boundary/unmatched edges, positive signed volume, every vertex normal agreeing with adjacent face normals `dot > 0.05`, zero degenerate triangles), bounds within `5%` of sim craft dimensions (`9.0 m × 6.2 m × 2.7 m`), base resting at `y = 0`, canopy framing `eyeOffsetM = 1.8 m`, rear thruster at aft extremity, and bit-for-bit byte identity across repeated runs.

## Measurements & visual verification

- **Mesh statistics (`buildPersonalShip()`):**
  - Vertices: **`3,184`**
  - Triangles: **`2,852`** (Level-0 craft ceiling: `15,000` — `19.0%` of budget)
  - Bounds (`SourceMesh` Y-up metres): `min = [-4.5000, 0.0000, -3.1000]`, `max = [+4.5000, +2.7000, +3.1000]`
  - Extents: **`9.0000 m`** length (`0.00%` error), **`6.2000 m`** wingspan (`0.00%` error), **`2.7000 m`** height (`0.00%` error)
  - Enclosed signed volume: **`22.581 m³`** (`0` non-manifold edges, `0` boundary edges, `0` degenerate triangles)
  - Triangles by material ID: `0: hull = 466`, `1: trim = 1,504`, `2: glass = 144`, `3: thruster = 456`, `4: underside = 282`
- **Verification commands (post-`PR #1089` `@arcward/core` swap):**
  - `pnpm exec vitest run tools/models/generate/personal-ship.test.ts` (with temporary untracked `@arcward/core` link while `#1097` `tools/models/package.json` lands): `1/1` file, `4/4` tests PASS (`134 ms`).
  - `pnpm exec biome check tools/models/generate/personal-ship.ts tools/models/generate/personal-ship.test.ts`: `2` files checked, `0` errors, `0` warnings (`49 ms`).
  - `pnpm exec tsc --noEmit --strict --noUncheckedIndexedAccess --verbatimModuleSyntax --allowImportingTsExtensions --erasableSyntaxOnly --skipLibCheck --target ES2023 --lib ES2023,DOM --module ESNext --moduleResolution bundler --types node tools/models/generate/personal-ship.ts tools/models/generate/personal-ship.test.ts`: PASS (`0` errors).
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
  - `pnpm exec turbo run typecheck lint test --affected` & `pnpm --filter @arcward/web build` (`474` modules, `397 ms`): PASS.
- **Four-side & 3/4 renders (direct shaded software rasterization of `buildPersonalShip()`):**
  - [Four-side orthographic sheet](2026-12-09-assets-model-personal-ship/personal-ship-four-sides.png)
  - [Front-starboard & rear-port 3/4 perspective views](2026-12-09-assets-model-personal-ship/personal-ship-hero-3q.png)

## Notes

- `#1095` (`PR #1089`, `contract-models`) has merged onto `main` and `personal-ship{,.test}.ts` imports directly from `@arcward/core`. Once `#1097` (`PR #1129`, `tools/models/package.json`) lands on `main`, `pnpm --filter @arcward/tool-models test` will automatically discover and execute `tools/models/generate/personal-ship.test.ts` in CI.
