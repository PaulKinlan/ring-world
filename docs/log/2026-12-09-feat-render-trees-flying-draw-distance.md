# 2026-12-09 — `feat(render/trees)`: altitude-adaptive flying forest draw distance & zero tree shrinking

**Tool / model:** `[antigravity gemini-4-neon]` (agent `scale-specs`)

## Context

Addresses direct user playtest feedback ("The draw distance isn't all that good when flying specifically when flying. It breaks the illusion, also I see that the trees shrink etc") for `TreePass` (`packages/render/src/trees/`), Track A of the flying draw-distance strike team (paired with `@waterfalls`'s Track B canopy-matched far terrain continuity, `@bank-lip`'s Track C extended clouds, and `@visual-qa`'s 4-altitude Apple Metal 3 benchmark).

## Root causes identified & fixed

1. **Eliminated visible tree shrinking when flying toward forests (`bands.ts`, `cull.wgsl`):**
   - Previously, `evaluateTreeBands` and `cull.wgsl` inflated distant kept impostors by `sqrt(2) = 1.414×` (`800..1,000 m`) and `sqrt(5) = 2.236×` (`1,440..1,800 m`). While slow on foot, flying toward a forest at `100–300 m/s` caused every tree in front of the player to visibly **shrink from `2.24×` down to `1.41×` down to `1.0×`** in real time.
   - Removed all distance-dependent impostor scale inflation/shrinking: every tree now keeps **constant `1.0×` true world scale** across every band (`0..5,200 m`), thinning strictly via pure stochastic rank-based IGN screen-door alpha dither (`impostorWeight`). This also removes the redundant second frustum-refine pass in `cull.wgsl` and eliminates `5×` distant billboard overdraw on Apple Metal 3.
2. **Altitude-adaptive flying forest draw distance (`bands.ts`, `cull.wgsl`, `pass.ts`, `impostor-draw.wgsl`):**
   - `TreePass` previously used fixed walking-height bands (`simpleEndM = 500 m`, `impostorEndM = 3,000 m` on `high`; exact half on `low`) regardless of altitude above ground (`aglM`).
   - Added smooth allocation-free altitude scaling (`altitudeBandFactor(aglM)` ramping from `0` at `<= 25 m` AGL to `1` at `>= 300 m` AGL via `treeBandDistancesInto`):
     - Ground baseline (`aglM <= 25 m`) stays **100% bit-identical** (`120 / 500 / 1000 / 1800 / 3000 m` on `high`, `0.5×` on `low`).
     - Flying high (`>= 300 m` AGL) expands Band 1 simplified meshes (`500 -> 750 m` on `high`) and extends the cheap indexed 4-vertex impostor skirt to **`5,200 m` (`5.2 km`)** on `high` (`2,600 m` on `low`), with dense `100%` impostors held out to `1,800 m`, `50%` out to `2,800 m`, `20%` out to `3,800 m`, and a smooth `1.3 km` horizon dissolve (`3,900..5,200 m`) at constant `1.0×` scale into far terrain canopy albedo.
   - `TreePass` tracks local terrain elevation from the nearest resident plant tiles (`<= 1,024 m`) so flying over elevated plateaus measures true AGL and walking on mountains stays strictly at ground baseline; updates `TreePass.stats.maxDistM` dynamically and lifts `MAX_VISIBLE_IMPOSTOR` from `98,304` to `131,072` (`+1.0 MiB`).
3. **Behind-camera LRU slot pinning deadlock (`residency.ts`):**
   - `PlantResidency.update()` previously called `touchByString(..., frame)` even for off-axis `!sel.inView` tiles behind the camera, pinning them to the current frame and blocking `PlantTilePool.allocate()` eviction once `maxDistM` exceeds `~3.2 km`.
   - Fixed by checking `if (!sel.inView) continue;` before `touchByString` (preserving the 360° `512 m` `NEAR_KEEP_RADIUS_M` safety ring which is always `inView: true`).
   - Increased streaming throughput in `qualityTreeResidencyConfig`: `high` (`capacity: 512`, `uploadBytesPerFrame: 1 MiB`, `maxOutstanding: 128`) and `low` (`capacity: 224`, `uploadBytesPerFrame: 384 KiB`, `maxOutstanding: 64`).
4. **Missing-impostor fade cliff while new variants bake (`cull.wgsl`, `impostors.ts`):**
   - `cull.wgsl` now holds Band 1 solid up to `simpleEnd` whenever `!impReady` instead of fading trees into transparent gaps while a newly-seen forest variant bakes, and `DEFAULT_BAKE_VIEWS_PER_FRAME` increased from `4` to `8` (2 frames/variant instead of 4).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (all 14 repo checks incl. `wgsl`, `content-manifest`, `exports`)
- `pnpm exec biome check packages/render/src/trees/`: PASS (`23` files, `0` issues)
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: PASS (`7/7` files, `49/49` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts` (Apple Metal 3 Chromium WebGPU): PASS (`1/1` file, `11/11` tests)
- `pnpm --filter @arcward/web build`: PASS
