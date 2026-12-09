# 2026-12-09: `gpu.prepass` TBDR phase scheduling, foreground tree opaque prepass split, tree cull pruning, and water prepass cuts (`Refs #794, Refs #736`)

- **Tool / Model:** Antigravity (`render-taa`, `gemini-4-neon-xhigh`)
- **Branch:** `antigravity/perf-794-prepass`
- **Issues:** `Refs #794`, `Refs #736`

## 1. Real Apple Metal 3 Contributor Ablation (`1920×1080 high`, `apple · metal-3`, unquantized Dawn timestamps)

Measured on `origin/main@cfb5df72` (with `no-render-shadows` prior to `#1197` landing; `ShadowResources` is unused in prepass):

| Variant | `gpu.prepass` p50 (p95) | Contributor delta |
| --- | --- | --- |
| `star-full` | `2.303 ms` (`2.545 ms`) | full M1.5 prepass |
| `star-no-gc` | `2.306 ms` (`3.484 ms`) | GroundCover prepass `~0.00 ms` |
| `star-no-surfaces` (`terrain-only` `1.114 -> 1.001`) | `2.294 ms` (`2.611 ms`) | Surfaces fine-planar in terrain prepass `~0.11 ms` |
| `star-no-trees` | `1.593 ms` (`2.283 ms`) | Trees (`#prepareCull` + mesh/impostor prepass) **`+0.710 ms` (31%)** |
| `star-no-water` | `1.750 ms` (`2.732 ms`) | Water (`prepass.waterSurface` 2nd full-res render pass) **`+0.553 ms` (24%)** |
| `star-terrain-only` (incl. `horizon-skirt`) | `1.114 ms` (`1.340 ms`) | Terrain + MRT stores (`depth32float`/`normalRoughness`/`motion`) **`48%`** |
| `star-no-skirt` vs `star-full` (`2.425` / `p95 3.706`) | `2.296 ms` (`2.824 ms`) | `OverviewSkirtPass` drawing in Phase (a) before terrain **`+0.129 ms p50` / `+0.882 ms p95`** |
| `first-light-full` -> `no-trees` -> `terrain-only` | `2.019 -> 1.586 -> 1.101 ms` | Trees `+0.433 ms`, Water+GC `+0.485 ms`, Terrain+MRT `1.101 ms` |

## 2. What I Changed

1. **Four-phase TBDR scheduling in `PrepassPass` + `FrameHookPass` (`packages/render/src/frame/hifi-hooks.ts`, `packages/render/src/prepass/{pass,pass.test}.ts`):**
   - Added optional `prepassOpaque?(ctx, pass)` hook so discard-using foreground passes (like `TreePass`) emit their discard-free opaque meshes in **Phase (a)** *before* base terrain (`TerrainPass`), letting hardware HSR / Early-Z reject covered `TerrainPass.fsPrepass` fragments while fading/impostor draws stay in **Phase (c)** after terrain.
   - Added optional `prepassBackground?: boolean` flag scheduled in **Phase (d)** *after* foreground, terrain, and discard passes so distant background passes (like `OverviewSkirtPass`, `order = 210 > PASS_ORDER.terrain`) no longer draw in Phase (a) ahead of terrain.
2. **Background prepass + vertex-hoisted motion on `OverviewSkirtPass` (`packages/render/src/horizon-skirt/{pass,pass.test,skirt.wgsl}`):**
   - Marked `OverviewSkirtPass.prepassBackground = true` so Early-Z skips ~98%+ of covered skirt fragments.
   - Factored `computeSkirtVert` and added `@vertex fn vsPrepass` (preserving bit-identical `@invariant @builtin(position)`) hoisting `prevClip = frame.prevViewProj * vec4(camRelPos, 1.0)` once per vertex and using the analytical cylinder-aligned normal in `fsPrepass` (horizon skirt sits >= 256 m, well past GTAO 220 m and contact-shadow 45 m fades; lit `fs` retains the full 4-tap finite-difference relief normal).
3. **Foreground opaque prepass split, 2-group prepass layouts, and compute cull pruning on `TreePass` (`packages/render/src/trees/{pass.ts,cull.wgsl}`):**
   - Exposed `TreePass.prepassOpaque()` for Band 0/1 discard-free opaque meshes (Phase (a)) and deduplicated against `prepass()` (Phase (c) fade + impostors) while preserving standalone `prepass()` compatibility.
   - Split prepass pipelines onto dedicated 2-group layouts (`[meshBgl/impostorBgl, bucketBgl]`), removing unnecessary `shadows.flush()` and `ShadowResources`/`AmbientResources` binds during `PrepassPass`.
   - In `trees/cull.wgsl`: added exact zero-trig law-of-cosines inner-cylinder distance early-out + `distSq < impEndSq` check before `sincSafe`/`sqrt`, and gated `csCount` shared-memory zeroing/flushing by workgroup-uniform `tileMask` plus `wgAnyVisible` early-exit on empty chunks.
4. **`WaterPass` prepass skip & mid-range stride-2 mesh (`packages/render/src/water/{pass.ts,prepass.test.ts}`):**
   - Skips `prepass.waterSurface` (`hasPrepassWork = false`) on `laptop` tier (`quality !== 'high'`) or when `ReflectionsPass` is absent from `ctx.passes`, since only hero-tier SSR reads `waterDepth`/`waterSurface`.
   - Adds a stride-2 (`32×32`, 4× fewer triangles) prepass index buffer used solely in `prepass()` for mixed shoreline tiles >= 260 m (past Gerstner wave displacement), with `cullMode: 'back'` on the above-water prepass pipeline, while `water.lit` retains the exact `64×64` mesh for zero visual difference.

## 3. Exact Same-Commit Apple Metal 3 Before vs After (`origin/main@6df615ce`, `1920×1080`, full M1.5 + `#1197` shadows ON, `0` WebGPU errors)

| Scene | Before `gpu.prepass` p50 (p95) | After `gpu.prepass` p50 (p95) | `gpu.prepass` Delta | Total GPU Before -> After |
| --- | --- | --- | --- | --- |
| `ref-into-the-star` (`high`) | `2.597 ms` (`5.129 ms`) | **`2.147 ms` (`3.421 ms`)** | **`-0.450 ms (-17.3%)` p50 / `-1.708 ms (-33.3%)` p95** | **`12.479 -> 11.122 ms (-10.9%)`** |
| `ref-into-the-star` (`low` / laptop) | `1.514 ms` (`2.662 ms`) | **`1.201 ms` (`2.091 ms`)** | **`-0.313 ms (-20.7%)` p50 / `-0.571 ms (-21.5%)` p95** | — |
| `ref-into-the-star` (`no-render-reflections`) | `2.495 ms` (`3.903 ms`) | **`1.707 ms` (`2.538 ms`)** | **`-0.788 ms (-31.6%)` p50 / `-1.365 ms (-35.0%)` p95** | `12.131 -> 11.651 ms (-4.0%)` |
| `ref-first-light` (`high`) | `1.836 ms` (`2.576 ms`) | **`1.831 ms` (`2.525 ms`)** | `-0.005 ms` (`-0.051 ms` p95) | `9.587 -> 9.573 ms` |

## 4. Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm exec biome check` (changed files): `0` issues
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS
- `@arcward/render` Node Vitest (`src/prepass/`, `src/horizon-skirt/`, `src/water/`, `src/trees/`): **13/13 files, 65/65 tests PASS** (`428 ms`)
- `@arcward/render` Chromium WebGPU (`src/horizon-skirt/pass`, `src/water/pass`, `src/trees/pass`, `src/frame/hifi`): **4/4 files, 18/18 tests PASS** (`2.83 s`, `0` GPU errors; `trees` warm encode CPU `0.095 ms`, `horizon-skirt` `0.006 ms`)
- `pnpm --filter @arcward/web build`: PASS (`499` modules, `449 ms`)

## 5. Remaining `#794` Prepass Follow-ups

With scheduling, skirt, tree cull/opaque split, and laptop/no-reflections water skips landed, the remaining `gpu.prepass` time on `ref-into-the-star (high)` (`2.147 ms`) splits cleanly into:
1. `TerrainPass.prepass()` (~`1.06 ms` alone after `#1071` raised `COARSE_MESH_MIN_LEVEL_HIGH` to `9` — 4× vertex count on levels 3–8 plus `normalRoughness`/`motion` MRT stores).
2. `prepass.waterSurface` (~`0.44 ms` on hero tier — second full-res `1920×1080` render pass loading `depth32float` and storing `waterDepth` + `waterSurface`; cutting further requires either half-res water prepass targets via a `packages/core` contract PR or skipping distant water tiles beyond SSR effective range).
3. `TreePass` impostor prepass + `#prepareCull` remaining cost (~`0.4–0.5 ms`).
