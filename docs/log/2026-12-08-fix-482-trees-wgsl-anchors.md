# 2026-12-08 — Fix `main-red` #482: align `trees/pass.ts` shader hook anchors with PR #470

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/fix-482-trees-wgsl-anchors` (from `origin/main` `a252411`)
- **Closes:** #482
- **Cause:** `PR #470` (`#409`, `a252411`) hoisted lighting/trig into the vertex shaders of `packages/render/src/trees/trees.wgsl` and `packages/render/src/trees/impostor-draw.wgsl`, extracted `shadeTreeLit()` in `packages/render/src/trees/lighting.ts`, switched `impostor-draw.wgsl` to aspect-fitted `qFit` quads, and dropped `@builtin(frag_depth)` for Early-Z. That invalidated the textual hook anchors merged in `PR #368` (`#152`, `9f7eec7`) inside `packages/render/src/trees/pass.ts`, throwing `Error: trees.wgsl out anchor not found` at module evaluation time in `Main` run `48100469762`.

## What changed (strictly `packages/render/src/trees/pass.ts`; raw `.wgsl` and `lighting.ts` untouched)

1. **`buildTreeLightingWgsl()`:** Hooked `shadeTreeLit(...)` directly (adding `viewDir`, `distM`, `camRelPos`, `screenUv` where `ambientAt`, `shadowAt`, and `shadeFoliage` are applied) and kept `shadeTreeSurface(...)` forwarding those four arguments.
2. **`buildTreeMeshShaderWgsl()`:**
   - Added `@location(3) camRelPos` and `@location(4) prevCamRelPos` after `@location(2) shadeData` in `VOut`.
   - Matched `PR #470`'s Band-1 LOD-1 leaf-flutter gate (`(bucket.ids.x & 64u) == 0u && in.attrs.x > 0.0`) inside `TREE_MESH_WIND_HOOKED`'s previous-frame wind reconstruction so LOD-1 silhouettes do not emit phantom flutter motion vectors.
   - Anchored vertex outputs on `out.worldNormal = worldNormal;` while keeping `PR #470`'s `VERTEX`-only `palette` lookup, `shadedAlbedo`, and `backScatter` hoisting intact.
   - Replaced both `shadeTreeLit(...)` return calls (`fsOpaque` and `fs`) via `replaceAllAnchor` to forward `viewDir`, `distM`, `in.camRelPos`, and `in.clipPos.xy * frame.internalSize.zw`.
3. **`buildTreeImpostorShaderWgsl()` & `TREE_IMP_PREPASS_WGSL`:**
   - Appended `@location(4) @interpolate(flat) hookViewDirDist`, `@location(5) camRelPos`, and `@location(6) prevWindDelta` after `PR #470`'s `@location(3) @interpolate(flat) lightParams`.
   - Anchored wind injection on `PR #470`'s tight-fitted `qFit.x` / `qFit.y` expression (`impostor-draw.wgsl:168`).
   - Hooked `shadeTreeLit(shadedAlbedo, worldN, 0.72, in.lightParams.y)` in `fs` using perspective-correct `in.camRelPos` and hoisted `in.hookViewDirDist`.
   - Updated `TREE_IMP_PREPASS_WGSL` to match `PR #470`'s `VOut` (`atlasParams`, `rotTrig`), `elevT` fast-path, pre-`normalDepthAtlas` `albedoSample.a < 0.45` discard, and dropped `@builtin(frag_depth)` so Early-Z stays active and `#impostorEqualPipeline` matches the invariant quad clip depth written in the prepass (using `prevCamRelPos = in.camRelPos + in.prevWindDelta`).

## Verification (`a252411` base, silent headless Apple Metal 3)

- `pnpm exec biome check packages/render/src/trees/pass.ts` — pass (`1` file, `0` fixes).
- `pnpm --filter @arcward/render typecheck` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/trees/ src/frame/hifi.browser.test.ts src/frame/hifi-targets.test.ts` — **7/7 files, 35/35 tests pass** (`2.59 s`, `0` GPU errors):
  - `src/trees/pass.browser.test.ts`: **5/5 pass** (`492 ms`, `warm encode CPU max=0.105 ms`).
  - `src/frame/hifi.browser.test.ts`: **3/3 pass** (`459 ms`, compiles both `buildTreeMeshShaderWgsl()` and `buildTreeImpostorShaderWgsl()`, pixel-identical terrain prepass capture).
  - Node suites (`bands`, `meshes`, `impostors`, `residency`, `hifi-targets`): **5/5 pass** (`27/27`).
- Full affected CI verification (`pnpm check --concurrency=3`) runs on this PR.
