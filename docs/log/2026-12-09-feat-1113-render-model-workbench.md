# 2026-12-09 — `render-model-workbench` (`#1113`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Task:** `docs/tasks/render-model-workbench.md` (`#1113`, Wave 15)
- **Branch:** `antigravity/feat-1113-render-model-workbench`

## What changed

Implemented the interactive 3D models workbench and automated real-GPU budget check strictly within the files owned by `#1113`, wired directly to the real shipping `@arcward/core` model contracts, `readModelGlb` reader, `ModelPass`, and `material/` weathering module:

1. **`packages/render/workbench/models.html`** — Interactive workbench auto-discovered by the repo's Vite workbench host at `/wb/render/models.html` (`pnpm wb models`). Provides controls for:
   - Scene mode (`Single model inspect` vs `2,000 instances (3 models)`)
   - Model selector (`Ruin Obelisk`, `Builder Arch`, `Flycycle Hull`)
   - Forced LOD (`auto` / `LOD 0` / `LOD 1` / `LOD 2`)
   - Star class (all shipped `@arcward/content` star classes)
   - Ring condition (`pristine`, `weathered`, `failing`, `wrecked`)
   - Province style (all shipped `@arcward/content` province styles)
   - Time-of-day slider, auto-orbit toggle, drag-to-orbit + scroll zoom, and Reset (`R`)
   - Live HUD reporting `gpu.models` (ms vs `BUDGETS.modelsGpuMs` = `0.80 ms` budget), `render.frame`, active/visible instance counts, drawn triangle count, and active LOD.
2. **`packages/render/workbench/models.ts`** — Drives the real shipping `ModelPass` inside `Renderer`:
   - Imports `BUDGETS`, `MODEL_INSTANCE_FIELD`, `MODEL_INSTANCE_STRIDE`, `DecodedModel`, and `ModelManifest` directly from `@arcward/core`.
   - Uses `ModelPass` (`../src/models/pass.ts`), `readModelGlb` (`../src/models/glb.ts`), `modelProvinceLook` / `weatherAmount` (`../src/models/material/index.ts`), and `octEncode` (`../src/wgsl/octahedral.ts`).
   - Builds three procedural colour-free 3-LOD `DecodedModel`s (`ruin-obelisk`, `ruin-arch`, `craft-flycycle`) in right-handed `+y` up CCW space with octahedral `snorm16x2` normals, `unorm16x2` UVs, and `unorm8x4` material/AO/wear channels, plus pre-built forced-LOD view wrappers (`lod-0`, `lod-1`, `lod-2`) so users can force any LOD level in `ModelPass`.
   - Supports optional `?manifest=1` loading of published Wave 16 `.glb` models via `readModelGlb` when available without generating 404 console noise when absent.
   - Exposes `globalThis.__modelsWorkbench` (`ready` gated on `started && renderer.stats.passes.includes('models')`) for headless real-GPU measurement.
3. **`tools/bench/gpu-checks/render-models.ts`** — Headless Playwright WebGPU script serving the workbench on real GPU hardware at `1920×1080`, capturing 4 inspection screenshots (optional `--out=<dir>`), switching to `2,000` instances of `3` models at laptop tier (`1920×1080`), asserting `0` WebGPU/console/page errors and `gpu.models p95 <= BUDGETS.modelsGpuMs` (`0.80 ms`), and printing a markdown measurement table including visible instance count and draw count.

## Checks & Real-GPU Measurements

Verified locally on `apple · metal-3` against the shipping `ModelPass` after merging `origin/main` (including `#1089` `contract-models`, `#1151` `render-model-reader`, `#1128` `render-model-weathering`, and `#1125` `render-model-pass`):

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck` & `lint`: **PASS** (`404` files, `0` issues)
- `pnpm --filter @arcward/tool-bench typecheck` & `lint`: **PASS** (`71` files, `0` issues)
- `node tools/bench/gpu-checks/render-models.ts --headless --out=... --seconds=1.5`: **PASS**

| Tier | Instances | Visible / Draws | Triangles | `gpu.models` p50 (ms) | `gpu.models` p95 (ms) | Budget (ms) | `render.frame` p50 (ms) | Samples | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| laptop (1920x1080) | 2000 | 1005 / 16 | 44220 | 0.084 | 0.115 | 0.80 | 0.196 | 30 | PASS |

- WebGPU uncaptured errors: `0`. Console errors: `0`. Page errors: `0`.
- Visually inspected all 4 full-frame `1920×1080` captured screenshots (`01-obelisk-pristine-g.png`, `02-arch-weathered-k.png`, `03-flycycle-f-star.png`, `04-bench-2000-laptop.png`) rendered through the real `ModelPass` — confirmed crisp outward-wound solid geometry across all 3 procedural models, clean forced-LOD and condition/star-class controls, and clean 2,000-instance field layout at `7.0×` under the `0.80 ms` GPU budget.
