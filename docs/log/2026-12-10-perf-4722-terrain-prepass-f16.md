# 2026-12-10 — `perf-4722-terrain-prepass-f16` (`Refs #4722`, Slice 3)

- **Tool / Model:** Antigravity (`render-post`, `opus-5.5-high`)
- **Issue:** Refs `#4722` (MacBook Retina `gpu.prepass` and coalesced `gpu.terrain`), Slice 3: `packages/render/src/terrain/`
- **Branch:** `antigravity/perf-4722-terrain-prepass-f16` (off `origin/main` `4b7c78e90`)

## What changed

1. **`terrain.wgsl` lit `VOut`, 76 B -> 68 B of varyings:**
   - `cylAndMorph` (cosTheta, sinTheta, morph, flat-water suppression) is now `tv4` (`vec4<f16>` under `shader-f16`, `vec4<f32>` otherwise). That cuts this varying from 16 B to 8 B.
   - All four components are bounded to `[-1, 1]` (morph is clamped at line 474; suppression is a product of `[0, 1]` factors). `computeTerrainVert` also narrows through an explicit `clamp(vec4<f32>(...), -1, 1)`, so the f16 value is always finite.
   - Readers in `fs`, `fsM1` and `fsSurfacesFar` widen once with `f32(...)` before the unchanged f32 lighting and normal basis (`TERRAIN_NORMAL_ANCHOR`, `TERRAIN_NORMAL_HOOKED`, `TERRAIN_NORMAL_SURFACES_FAR_HOOKED`, `TERRAIN_NORMAL_M1_ROTATED`, `morph`, `suppressFrac`).
   - `camRelPos`, `atlasUv`, `parentUv`, `detailCoord`, `waterState` and `layerInfo` stay 32-bit.
2. **`pass.ts` `PrepassVOut`, 84 B -> 78 B:**
   - `cylAndMorph: tv3` (12 B -> 6 B).
   - `waterState` stays `vec3<f32>` because it carries the unwrapped Option B `sBandCoord`. `pos`, `camRelPos`, UVs, `detailCoord` and `prevClip` also stay f32.
3. **`pass.ts` `PrepassFarVOut`, 28 B -> 24 B:**
   - The old `cylCosSin: vec3<f32>` (xy basis plus z `sBandCoord`) is split into `cylCosSin: tv2` and a dedicated `sBandCoord: f32`. This keeps `fract(sBandCoord)` window cutout edges exact.
4. **`fsPrepass` / `fsPrepassFar` ALU:**
   - The far (>= 225 m) and `!surfacesOn` branches now read the packed `tv3`/`tv2` basis and `morphH` natively in `tf`/`tv3`. They previously round-tripped `f32 -> tf(...)`.
   - Only the surfaces branch widens, once, with `vec2<f32>(cylH.xy)` for `evaluateTerrainSurfacePrepassGrad`.
   - I left the surfaces-branch material classification (`classifyTerrainSurfaceId` thresholds, `pIsWater` blends) in f32 on purpose. Narrowing it could flip discrete surface IDs at threshold edges, which is a golden risk this slice should not take.
5. **Distant micro-normal skip (brief item 3):** already in place. `fsPrepass` returns at `dist2 >= 225^2` after the uniform-control-flow derivatives and before any tile or surface texture tap. GTAO exits at 220 m and contact shadows at 45 m, so no further threshold is safe without changing GTAO inputs.
6. **`pass.test.ts` (new, 3 tests):**
   - Parses the composed f16/f32 `VOut`, `PrepassVOut` and `PrepassFarVOut` and checks types and exact byte totals (`76->68`, `84->78`, `28->24`). It also checks that only the cylinder varying narrows and that `sBandCoord` and `waterState` stay f32.
   - Checks the ordered clamp, the explicit widening (3 lit readers), native f16 prepass reads, zero `x == x`, zero bare `h` literals, and a clean f32 fallback (no f16 types).
   - Runs binary16 + FTZ numerics over 12,000 samples (R = 1,000 km / 30,000 km / 1.53e11 m, ds up to 1,200 km or half the ring, slopes up to 1.6). Results:
     - `maxAngleErr = 3.161e-4 rad`
     - `maxLenErr = 3.216e-4`
     - oct 8-bit difference `<= 1 LSB`
     - morph/suppression error `2.442e-4` (`<= 2^-12`)

## Verification

### Off-GPU (draft push / Part-1 audit)
- `biome check packages/render/src/terrain/`: 50 files, no fixes needed.
- `tsc -p packages/render/tsconfig.json --noEmit`: 0 errors.
- `vitest --project node src/terrain/`: **14/14 files, 111/111 tests PASS**. `pass.test.ts` with `--repeats 10`: PASS.
- `pnpm check --browser=none`: **PASS in 21 s**. Repo checks 17/17 (including `wgsl`). `@arcward/render:lint` and `typecheck` clean. `@arcward/render:test:node`: **295/295 files, 2,083/2,083 tests**. `@arcward/web:test:node`: **268/268, 1,527/1,527**. `@arcward/web:build` PASS.

### Real Apple Metal 3 (`[gpu-lock]` pending)
- Pending: `terrain/pass.browser.test.ts` (golden <= 1% pixels over 12/255; f16 and f32 pipelines must compile with 0 validation errors), `shadows/lit-wiring.browser.test.ts`, paired ABA `pnpm bench` on `macbook-coastal-high` and `macbook-great-bare-high` (`gpu.prepass`, `gpu.terrain`), and full `pnpm check`.
