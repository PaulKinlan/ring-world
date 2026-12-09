# 2026-12-09 — `feat(render/trees)`: altitude-adaptive flying forest draw distance & missing-impostor fallback

**Tool / model:** `[antigravity gemini-4-neon]` (agent `scale-specs`)

## Context

Addresses direct user playtest feedback ("The draw distance isn't all that good when flying") for `TreePass` (`packages/render/src/trees/`), Track A of the 3-agent flying draw-distance strike team (paired with `@waterfalls`'s Track B canopy-matched far terrain continuity and `@visual-qa`'s Track C 4-altitude Apple Metal 3 benchmark).

## Root causes identified & fixed

1. **Altitude-blind walking-height LOD radii (`bands.ts`, `cull.wgsl`, `pass.ts`):**
   - `TreePass` previously passed fixed ground-level bands (`simpleEndM = 500 m`, `impostorEndM = 3,000 m` on `high`; exact half on `low`) regardless of camera height above ground (`aglM`).
   - Added smooth altitude scaling (`altitudeBandFactor(aglM)` ramping from `0` at `<= 25 m` AGL to `1` at `>= 300 m` AGL, allocation-free via `treeBandDistancesInto`):
     - Ground baseline (`aglM <= 25 m`) stays **100% bit-identical** (`120 / 500 / 1000 / 1800 / 3000 m` on `high`, `0.5×` on `low`).
     - Flying high (`>= 300 m` AGL) expands Band 1 simplified meshes (`500 -> 750 m` on `high`) and extends the cheap indexed 4-vertex impostor skirt to **`5,200 m` (`5.2 km`)** on `high` (`2,600 m` on `low`).
     - Introduced a continuous 4th cover-preserving ultra-far thinning tier (`20% -> 10%` rank prefix over `2,720..3,400 m`, `sqrt(5) -> sqrt(10)` scale so expected projected canopy area stays identically `1.00` while halving compute chunks and impostor instances across `3.4..5.2 km`) plus a wider `30%` horizon dissolve (`3,640..5,200 m`) into far terrain canopy albedo, and slightly broader atmospheric distance calming (`impostor-draw.wgsl` up to `0.28` over `500..5,000 m`).
   - `TreePass` tracks local terrain elevation from the nearest resident plant tiles (`<= 1,024 m`) so flying over elevated plateaus measures true AGL and walking on mountains stays strictly at ground baseline; updates `TreePass.stats.maxDistM` dynamically and lifts `MAX_VISIBLE_IMPOSTOR` from `98,304` to `131,072` (`+1.0 MiB`) to prevent late-slot species starvation in dense multi-species alien forests.
2. **Behind-camera LRU slot pinning deadlock (`residency.ts`):**
   - `PlantResidency.update()` previously called `touchByString(..., frame)` even for off-axis `!sel.inView` tiles behind the camera, pinning them to the current frame and blocking `PlantTilePool.allocate()` eviction once `maxDistM` exceeds `~3.2 km`.
   - Fixed by checking `if (!sel.inView) continue;` before `touchByString` (preserving the 360° `512 m` `NEAR_KEEP_RADIUS_M` safety ring which is always `inView: true`).
   - Increased streaming throughput in `qualityTreeResidencyConfig`: `high` (`capacity: 512`, `uploadBytesPerFrame: 1 MiB`, `maxOutstanding: 128`) and `low` (`capacity: 224`, `uploadBytesPerFrame: 384 KiB`, `maxOutstanding: 64`).
3. **Missing-impostor fade cliff while new variants bake (`cull.wgsl`, `impostors.ts`):**
   - When flying into a new forest province, Band 1 meshes previously dither-faded out over `[simpleFadeStart, simpleEnd]` even while `impReady === false`, leaving transparent gaps at `400..500 m`.
   - `cull.wgsl` now holds Band 1 solid up to `simpleEnd` whenever `!impReady`, and `DEFAULT_BAKE_VIEWS_PER_FRAME` increased from `4` to `8` (2 frames/variant instead of 4).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (all 14 repo checks incl. `wgsl`, `content-manifest`, `exports`)
- `pnpm exec biome check packages/render/src/trees/`: PASS (`23` files, `0` issues)
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: PASS (`7/7` files, `49/49` tests, `1.55 s`; `selectPlantTilesInto(3000m) = 0.0755 ms`, `packPlantTile(4096) = 0.0615 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts` (Apple Metal 3 Chromium WebGPU): PASS (`1/1` file, `11/11` tests, `1.46 s`; warm encode CPU max `0.105 ms` vs `3 ms` budget; verified `3.84..4.096 km` tile culled at `3,000 m` ground walk and rendered at `5,200 m` flying, plus `!impReady` Band 1 hold guard)
- `pnpm --filter @arcward/web build`: PASS
