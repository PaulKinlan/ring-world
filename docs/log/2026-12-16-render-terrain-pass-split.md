# 2026-12-16: Render Terrain Pass Split (`#6940`)

- **Task:** `#6940` (`Refs #5374`) — modularize `packages/render/src/terrain/pass.ts` (`3,853` LOC, `#1` largest file in the repository) into cohesive submodules and remove it from `tools/check/src/ratchets/god-files-allowlist.json`.

## Module Decomposition

Split `packages/render/src/terrain/pass.ts` into 10 strictly acyclic files, each under `600` LOC, while preserving all 15 public exports and every `TerrainPass` property/getter/method:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/render/src/terrain/pass-shared.ts` | 533 | Shared constants, public types, bucket/params/GPU state containers, attachment descriptors, and cylinder band helpers |
| `packages/render/src/terrain/pass-cutouts.ts` | 531 | Horizontal digging-pass cutout sanitization, merging, partial selection, and uniform staging |
| `packages/render/src/terrain/pass-lookahead.ts` | 388 | Floating-origin camera velocity tracking and predictive / craft-corridor tile prefetch |
| `packages/render/src/terrain/pass-draw.ts` | 180 | Indexed fine/coarse/farCoarse GPU draw submission for prepass and color passes |
| `packages/render/src/terrain/pass-sampling.ts` | 312 | CPU resident height sampling, height/curvature bound lookups, reference elevation smoothing, seabed clamping, and cache config |
| `packages/render/src/terrain/pass-pipelines.ts` | 586 | Async baseline pipeline warmups and specialized prepass/surface/M1 pipeline caching |
| `packages/render/src/terrain/pass-init.ts` | 534 | GPU buffer/shader/pipeline initialization, params upload, bind groups, rim-edge/clipmap wiring, and teardown |
| `packages/render/src/terrain/pass-prepare.ts` | 588 | Frame draw preparation, tile selection/streaming, bucket classification, and `TileInstance` packing |
| `packages/render/src/terrain/pass-encode.ts` | 419 | Prepass encoding orchestration and color pipeline / bucket resolution |
| `packages/render/src/terrain/pass.ts` | 596 | Slim `TerrainPass` facade, `encode()` render pass + `applySharedColorViewport()`, and public exports |

- **Allowlist delta:** Removed `"packages/render/src/terrain/pass.ts": 3853` from `tools/check/src/ratchets/god-files-allowlist.json` (`-3,853` cap LOC).
- **Guards preserved:** Standalone `beginRenderPass(desc)` paired directly with `applySharedColorViewport(...)` inside `TerrainPass.encode()`, and `LEGACY_ENCODE_PERF_NOW_ALLOWLIST['packages/render/src/terrain/pass.ts'] = 3` preserved unchanged.
