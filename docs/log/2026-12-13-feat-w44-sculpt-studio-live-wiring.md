# 2026-12-13 — Wire `/wb/sculpt/` live onto `mesh-ops` WASM, Nano Banana 3 studio bridge, and Wave 44-A SDF/subdivision recipes (`#5875`, Wave 44-C)

- **Issue:** `#5875`
- **Branch:** `antigravity/feat-5875-sculpt-live-wiring`
- **Owner / tool:** `[antigravity gemini-flash-next]`

## What changed

1. **`packages/render/src/index.ts` (additive re-export):**
   - Re-exported `models/mesh-ops/index.ts` (`computeCreaseNormals`, `weldVertices`, `orientOutwardCw`, `latheBezierProfile`, `chamferBox`, `buildBeveledPrism`, WASM/TS variants, and types) cleanly through `@arcward/render` (`0` symbol collisions; tree-shaken to `0 B` in prod `apps/web/dist/`).
2. **`tools/models/src/sculpt/studio-cli.ts` + `studio-cli.test.ts` & `apps/web/dev/sculpt-models-middleware.ts` + `sculpt-models-middleware.test.ts`:**
   - Added a strict allowlist dev bridge (`/_/sculpt/models/presets`, `/_/sculpt/models/build`, and `/_/sculpt/models/relief`, `apply: 'serve'`, `0 B` in `dist/`, `shell: false`, stdin JSON only) exposing Wave 44-A/B bounded `v128` WASM presets (`wave44/explorer-suit`, `wave44/sdf-beacon-pod`, `wave44/catmull-helm`, `wave44/loop-carapace`) and Explorer Suit relief normal PNGs to Layer 7 `@arcward/web` without violating Layer 8 boundaries.
   - Fixed stdout pipe flush (`> 65,536 B` GLB JSON output for `wave44/explorer-suit`) via callback-awaited `process.stdout.write` + `process.exitCode`, adjusted `wave44/sdf-beacon-pod` SDF bounds/thickness to stay strictly inside the Surface-Nets voxel domain (`0` boundary edges before & after LOD/GLB build), and added `> 64 KiB` pipe-flush + watertight `0`-boundary-edge regression tests (`studio-cli.test.ts`).
3. **`apps/web/vite.config.ts` & `apps/web/vite.config.test.ts`:**
   - Registered `sculptNanoBananaMiddleware(repo)` and `sculptModelsMiddleware(repo)` before `collectorProxy(...)` strictly inside `command === 'serve'` (`0 B` in `dist/`, verified in `vite.config.test.ts` and prod `vite build`).
4. **`apps/web/src/workbench/sculpt/**` (`mesh-ops-adapter.ts`, `procedural-recipes.ts`, `nano-banana-client.ts`, `sculpt-interactions.ts`, `wave44-models-client.ts`, `sculpt-ui.ts`, `entry.ts`, `sculpt.test.ts`):**
   - Wired `recomputeNormalsCrease` onto real `@arcward/render` `weldVertices` + bounded `v128` WASM `computeCreaseNormals` (preserving UV seams & `MODEL_MASK_BYTES` per corner).
   - Upgraded `recipe/lathe-artifact` and `recipe/chamfer-monolith` onto `@arcward/render`'s `latheBezierProfile` and `chamferBox`.
   - Fixed `nano-banana-client.ts` & `sculpt-interactions.ts` to decode full `#5859` bridge responses (`rawImageBase64`, `pbrRelief.normalPngBase64` / `mrPngBase64` loaded directly without double-Sobel, `reliefStamp.stampPngBase64`, default `repairSeam: true` in `pbr-relief` mode, and `offlinePlateBase64` bridge uploads with instant browser Sobel fallback). Filed `#5953` for the upstream `> 64 KiB` `process.exit()` pipe truncation bug discovered in `tools/models/src/nano-banana/cli.ts`.
   - Wired `entry.ts` / `sculpt-ui.ts` onto live `wave44/...` presets and automatic Wave 44-B Explorer Suit normal-map relief skin loading via `/_/sculpt/models/relief`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node dev/sculpt-models-middleware.test.ts src/workbench/sculpt/sculpt.test.ts`: `2/2` files (`11/11` tests) passed.
- `pnpm --filter @arcward/tool-models exec vitest run src/sculpt/studio-cli.test.ts`: `1/1` file (`3/3` tests) passed (including `> 64 KiB` stdout pipe flush and `0`-boundary-edge manifold checks across closed Wave 44 presets).
- Real Apple Metal 3 live dev verification (`/workbench/sculpt/` via `apps/web/vite.config.ts` on Chromium `apple · metal-3`, `0` console/page/request/WebGPU errors):
  - `GET /_/sculpt/nano-banana/status` (`200`, `offlineFallback: true`), `GET /_/sculpt/models/presets` (`200`, `4` presets), `GET /_/sculpt/models/relief?presetId=wave44%2Fexplorer-suit` (`200 image/png`).
  - Rendered `wave44/explorer-suit` (`5,227` verts, `1,942` tris, `138,268 B` raw `.glb`, `58,903 B` gz, `uncapturedErrors: 0`), `wave44/sdf-beacon-pod` (`1,897` verts, `3,744` tris, watertight `0` boundary edges, `uncapturedErrors: 0`), `POST /_/sculpt/models/build` on `wave44/catmull-helm` (`200`, `subdivideLevel: 2`, `192` tris, `3.88 ms`), `recipe/lathe-artifact` (`673` verts, `1,156` tris).
  - Visual inspection of 6-angle Metal 3 turnaround contact sheets confirmed clean Explorer Suit + backpack + visor shading and seamless SDF Beacon Pod geometry.
  - Verified live `POST /_/sculpt/nano-banana` compact `pbr-relief` (`normalPngBase64`, `200`) & `relief-stamp` (`stampPngBase64`, `200`), offline front blueprint + relief UI PNG uploads, ray-picked 3D feedback pin (`pinCount: 1`), and real browser file downloads (`recipe_lathe-artifact-turnaround.png`, `recipe_lathe-artifact.glb`, `annotations.json`).
- Full strict check (`env -u CI ARCWARD_BROWSER_WORKERS=2 pnpm check --strict`) & production `apps/web/dist/` isolation (`SCULPT_IN_DIST=0`, `NANO_IN_DIST=0`) run on final committed HEAD (pending below).
