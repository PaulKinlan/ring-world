# 2026-12-09 — `render-model-workbench` (`#1113`, Draft staged in parallel)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Task:** `docs/tasks/render-model-workbench.md` (`#1113`, Wave 15)
- **Branch:** `antigravity/feat-1113-render-model-workbench`

## What changed

Implemented the interactive 3D models workbench and automated real-GPU budget check strictly within the files owned by `#1113`:

1. **`packages/render/workbench/models.html`** — Interactive workbench auto-discovered by the repo's Vite workbench host at `/wb/render/models.html` (`pnpm wb models`). Provides controls for:
   - Scene mode (`Single model inspect` vs `2,000 instances (3 models)`)
   - Model selector (`Ruin Obelisk`, `Builder Arch`, `Flycycle Hull`)
   - Forced LOD (`auto` / `LOD 0` / `LOD 1` / `LOD 2`)
   - Star class (all shipped `@arcward/content` star classes)
   - Ring condition (`pristine`, `weathered`, `failing`, `wrecked`)
   - Province style (all shipped `@arcward/content` province styles)
   - Time-of-day slider, auto-orbit toggle, drag-to-orbit + scroll zoom, and Reset (`R`)
   - Live HUD reporting `gpu.models` (ms vs `0.80 ms` budget), `render.frame`, active instance count, drawn triangle count, and active LOD.
2. **`packages/render/workbench/models.ts`** — Packs three procedural colour-free 3-LOD meshes (`ruin-obelisk`, `ruin-arch`, `craft-flycycle`) in the 24-byte `MODEL_VERTEX_LAYOUT` (octahedral `snorm16x2` normals, `unorm16x2` UVs, `unorm8x4` material/AO/wear masks) and shades them from `@arcward/content` material + province palette offsets, star class light, and ring condition weathering with `@arcward/render`'s reversed-Z `depthCompare: 'greater'` and `frontFace: 'cw'` convention. Exposes `globalThis.__modelsWorkbench` for headless real-GPU measurement.
   - **Draft mirror note:** Staged in parallel while `#1095` (`contract-models`, PR `#1089`), `#1100` (`render-model-reader`, PR `#1151`), and `#1102` (`render-model-pass`, PR `#1125`) land on `main`. This PR remains **Draft** until those three PRs merge and the local mirror types/pass are replaced with direct `@arcward/core`, `createModelStore`, and `ModelsPass` imports.
3. **`tools/bench/gpu-checks/render-models.ts`** — Headless Playwright WebGPU script serving the workbench on real GPU hardware, capturing 4 inspection screenshots (optional `--out=<dir>`), switching to `2,000` instances of `3` models at `1920×1080` laptop tier, asserting `0` WebGPU/console/page errors and `gpu.models p95 <= 0.80 ms`, and printing a markdown measurement table.

## Checks & Real-GPU Measurements

Verified locally on `apple · metal-3`:

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck` & `lint`: **PASS** (`355` files, `0` issues)
- `pnpm --filter @arcward/tool-bench typecheck` & `lint`: **PASS** (`70` files, `0` issues)
- `node tools/bench/gpu-checks/render-models.ts --headless --out=... --seconds=1.5`: **PASS**

| Tier | Instances | Triangles | `gpu.models` p50 (ms) | `gpu.models` p95 (ms) | Budget (ms) | `render.frame` p50 (ms) | Samples | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| laptop (1920x1080) | 2000 | 46128 | 0.076 | 0.091 | 0.80 | 0.100 | 25 | PASS |

- WebGPU uncaptured errors: `0`. Console errors: `0`. Page errors: `0`.
- Visually inspected all 4 captured screenshots (`01-obelisk-pristine-g.png`, `02-arch-weathered-k.png`, `03-flycycle-f-star.png`, `04-bench-2000-laptop.png`) — confirmed outward `frontFace: 'cw'` winding, crisp lighting across G/K/F star classes and pristine/weathered conditions, and clean 2,000-instance field layout.

## Next steps before marking Ready

1. Once `#1089` (`contract-models`), `#1151` (`render-model-reader`), and `#1125` (`render-model-pass`) land on `main`, merge `origin/main` into this branch.
2. Delete the local Draft mirror in `packages/render/workbench/models.ts` and wire directly to `@arcward/core` (`BUDGETS.modelsGpuMs`, `MODEL_VERTEX_LAYOUT`, `MODEL_INSTANCE_STRIDE`, `DecodedModel`, `ModelManifest`) and `../src/models/{store,pass}.ts` (`createModelStore`, `ModelsPass`).
3. Re-run `pnpm check` and `node tools/bench/gpu-checks/render-models.ts --headless` against the real `ModelsPass`, update this log with the final real-pass measurements, and mark the PR ready for review.
