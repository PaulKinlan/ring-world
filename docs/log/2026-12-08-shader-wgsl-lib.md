# 2026-12-08 shader-wgsl-lib (issue #187 PR 2, refs #165)

Tool: Antigravity, model Gemini 4 Neon XHigh. Branch `antigravity/shader-wgsl-lib-1`.

## What was done

Implemented Deliverable 2 of `#187` (composable WGSL snippet library + static WGSL binding/portability lint) and the compile smoke check from `#165`:

- `packages/render/src/wgsl/`:
  - `octahedral.ts`: branchless octahedral normal encoding/decoding (`OCTAHEDRAL_WGSL` + exact TS mirrors `octEncode`/`octDecode`) ready for M1.5 `normalRoughness` (`rgba8unorm`) and `waterSurface` (`rgba16float`) targets.
  - `cylinder.ts`: shared cancellation-free inner-cylinder placement & arc normal rotation (`CYLINDER_MATH_WGSL` + TS mirrors `sincSafe`, `cylinderCamRelPos`, `cylinderRotateNormal`).
  - `depth.ts`: infinite reversed-Z depth reconstruction & view-ray helpers (`DEPTH_RECONSTRUCT_WGSL` + TS mirrors `pixelToNdc`, `linearDepthFromReversedZ`, `unprojectReversedZ` matching `NEAR_M = 0.05`).
  - `compose.ts` + `index.ts`: deduplicated snippet composer `composeWgsl(...parts)`.
  - `wgsl.test.ts`: pure Node verification across 1,000 Fibonacci-sphere normals (float error `< 1e-12`, 8-bit unorm quantization `< 0.75°`), small & great ring cylinder round-trips (`< 1e-3 m`), and reversed-Z unprojection from `0.05 m` to `1,000 km`.
  - `wgsl-compile.browser.test.ts`: WebGPU shader compilation & `createRenderPipelineAsync` smoke test covering the composed shared snippets plus every live M1 pass shader (`tonemap`, `debug-grid`, `sky`, `terrain`), catching hardware compiler traps such as Apple Metal 3's `MTLCompiler` error (`#165`).
- `tools/check/src/wgsl.ts` (+ `wgsl.test.ts`, wired into `tools/check/src/cli.ts`):
  - Static WGSL linter scanning `.wgsl` files and `/* wgsl */` template literals across `packages/` and `apps/`.
  - Enforces: `@group(0) @binding(0) var<uniform>` for `FrameUniforms`, Apple Metal 3 array-by-value helper guard & `lightSampleAtVec4` usage (`#165`), and rejection of WGSL 1.0 reserved words (e.g. `meta`) as struct member names.

## Checks run

- `pnpm --filter @arcward/tool-check run test`, `typecheck`, `lint`
- `pnpm --filter @arcward/render exec vitest run src/wgsl/`
- `pnpm --filter @arcward/render run typecheck && pnpm --filter @arcward/render run lint`
- `node tools/check/src/cli.ts`
