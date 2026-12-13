# 2026-12-13 — Wire `/wb/sculpt/` live onto `mesh-ops` WASM, Nano Banana 3 studio bridge, and Wave 44-A SDF/subdivision recipes (`#5875`, Wave 44-C)

- **Issue:** `#5875`
- **Branch:** `antigravity/feat-5875-sculpt-live-wiring`
- **Owner / tool:** `[antigravity gemini-flash-next]`

## What changed

1. **`packages/render/src/index.ts` (additive re-export):**
   - Re-exported `models/mesh-ops/index.ts` (`computeCreaseNormals`, `weldVertices`, `orientOutwardCw`, `latheBezierProfile`, `chamferBox`, `buildBeveledPrism`, WASM/TS variants, and types) cleanly through `@arcward/render` (`0` symbol collisions; tree-shaken to `0 B` in prod `apps/web/dist/`).
2. **`tools/models/src/sculpt/studio-cli.ts` + `studio-cli.test.ts` & `apps/web/dev/sculpt-models-middleware.ts` + `sculpt-models-middleware.test.ts`:**
   - Added a strict allowlist dev bridge (`/_/sculpt/models/presets` & `/_/sculpt/models/build`, `apply: 'serve'`, `0 B` in `dist/`, `shell: false`, stdin JSON only) exposing Wave 44-A/B bounded `v128` WASM presets (`wave44/explorer-suit`, `wave44/sdf-beacon-pod`, `wave44/catmull-helm`, `wave44/loop-carapace`) to Layer 7 `@arcward/web` without violating Layer 8 boundaries.
3. **`apps/web/vite.config.ts` & `apps/web/vite.config.test.ts`:**
   - Registered `sculptNanoBananaMiddleware(repo)` and `sculptModelsMiddleware(repo)` before `collectorProxy(...)` strictly inside `command === 'serve'` (`0 B` in `dist/`, verified in `vite.config.test.ts` and prod `vite build`).
4. **`apps/web/src/workbench/sculpt/**` (`mesh-ops-adapter.ts`, `procedural-recipes.ts`, `nano-banana-client.ts`, `sculpt-interactions.ts`, `wave44-models-client.ts`, `sculpt-ui.ts`, `entry.ts`, `sculpt.test.ts`):**
   - Wired `recomputeNormalsCrease` onto real `@arcward/render` `weldVertices` + bounded `v128` WASM `computeCreaseNormals` (preserving UV seams & `MODEL_MASK_BYTES` per corner).
   - Upgraded `recipe/lathe-artifact` and `recipe/chamfer-monolith` onto `@arcward/render`'s `latheBezierProfile` and `chamferBox`.
   - Fixed `nano-banana-client.ts` & `sculpt-interactions.ts` to decode full `#5859` bridge responses (`rawImageBase64`, `pbrRelief.normalPngBase64` / `mrPngBase64` loaded directly without double-Sobel, `reliefStamp.stampPngBase64`, and `offlinePlateBase64` bridge uploads with instant browser Sobel fallback).
   - Wired `entry.ts` / `sculpt-ui.ts` onto live `wave44/...` presets and automatic Wave 44-B `/assets/models/explorer/explorer-suit.normal.png` relief skin loading for `explorer/explorer-suit` & `wave44/explorer-suit`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/workbench/sculpt/sculpt.test.ts dev/sculpt-models-middleware.test.ts vite.config.test.ts`: `3/3` files (`17/17` tests) passed.
- `pnpm --filter @arcward/tool-models exec vitest run src/sculpt/studio-cli.test.ts`: `1/1` file (`2/2` tests) passed.
- Part-1 off-GPU strict workspace check (`env -u CI pnpm check --strict --browser=none`) and `SCULPT_IN_DIST=0` bundle check recorded on committed PR head; real Metal 3 Chrome `[chromium-slot]` check pending.
