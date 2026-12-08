# 2026-12-08 shader-handbook (issue #187, PR 1)

Tool: Antigravity, model Gemini 4 Neon XHigh. Branch `antigravity/shader-handbook-1`.

## What was done

Authored Deliverable 1 of issue `#187` (`Refs #187`) as a docs-only Living Shader Handbook under `docs/shaders/`, grounded directly in the live M1 shaders and rendering core on `main` (`56c3b28`):

- `docs/shaders/README.md`: master handbook index, Mermaid pipeline dataflow diagrams for both active M1 passes and the planned 14-stage M1.5 pipeline (`docs/design/34-rendering-pipeline.md`), live M1 and planned M1.5 render target tables, M1/M1.5 GPU budgets with real Apple Metal 3 baselines from PR `#139` (`render-sky`) and PR `#143` (`render-terrain`), and pass-authoring checklist.
- `docs/shaders/00-conventions.md`: shared render-pass discovery/ordering/clearing conventions (`docs/decisions/2026-12-08-render-pass-conventions.md`), camera-relative left-handed coordinate frame & clockwise winding (`frontFace: 'cw'`), infinite reversed-Z projection & unprojection (`NEAR_M = 0.05`), complete 304-byte `FrameUniforms` byte-offset table (`packages/core/src/frame-uniforms.ts`), `@arcward/light` 16-float uniform packing table for Shadow Squares / Orbital / Artificial schemes (`packages/light/src/`), ring-scale precision & cancellation rules (`docs/design/21-player-movement-and-camera.md`), and the Apple Metal 3 / Dawn / SwiftShader portability matrix (array-by-value `MTLCompiler` crash `#165`, empty-compute-pass timestamp elision `#209`, unfilterable `r32float`, default device limits, reserved WGSL keywords, and SwiftShader queue-draining rules).
- `docs/shaders/01-sky.md`: full technical reference for `SkyPass` (`order = 100`, `packages/render/src/sky/`), shader composition order, `@group(0)` bindings `0..4`, 144-byte `SkyUniforms` layout, cancellation-free ray-cylinder/rim-wall/dual-air-shell equations, `SKY_ATMOS_WGSL` contract for Wave 4 `render-atmosphere` (`#36`), and Metal 3 baseline.
- `docs/shaders/02-terrain.md`: full technical reference for `TerrainPass` (`order = 200`, `packages/render/src/terrain/`) and `DepthProbePass` (`order = 250`), 65×65 grid + 4 edge skirts geometry, `@group(0)` bindings `0..4`, `TerrainParams` (272 B) and `TileInstance` (64 B, including `tileInfo.w` parent morph packing), float64 camera-relative rim clamping, 4–6 tap border-padded normal reconstruction, exact `sincSafe` cylinder placement, and Metal 3 baseline.
- `docs/shaders/03-post-and-debug.md`: `ToneMap` (`packages/render/src/frame/tonemap.ts` Narkowicz ACES + `SRGB_ENCODE` + `PostToneMapHook`), `DebugGridPass` (`order = 900`, `packages/render/src/debug/pass.ts`), and the 14-stage M1.5 shader roadmap table + `#187` follow-up deliverables (`packages/render/src/wgsl/` snippets + `?flags=shader-debug` inspector).

## Checks run

- `node tools/check/src/cli.ts`: layers, imports, determinism, and task files all pass.
- Verified every struct byte offset, binding index, file path, and GPU measurement against the live files on `main` (`56c3b28`).

## What is left / follow-ups (`Refs #187`)

- PR 2: Composable shared WGSL snippets (`packages/render/src/wgsl/`) + static Metal 3 portability lint in `tools/check` (`#165`).
- PR 3: Live `?flags=shader-debug` G-buffer & pass buffer inspector pass in `@arcward/render`.
