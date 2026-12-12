# 2026-12-12 — Fix #5355: Reject Solid/Black Compositor Frames in Visual Bench Capture & `--update`

- **Issue:** #5355 (`tool-bench: the SwiftShader guard cannot see a black compositor frame, so cli.ts --update can commit black software baselines`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5355-visual-uniform-frame-guard`

## Root Cause

`probeWorkerWebGpu` checks whether a worker `OffscreenCanvas` can present on a SwiftShader adapter, which still passes when Dawn runs on SwiftShader while Viz/ANGLE uses a mismatched Vulkan ICD and outputs a solid black compositor frame (`#5340`). Without a captured-frame sanity check, `node tools/bench/visual/cli.ts --update` would overwrite `tools/bench/visual/baselines/software/*.png` with solid black images.

## Changes

- `tools/bench/visual/png.ts`: Added `inspectUniformFrame(image: RgbaImage): UniformFrameCheck` (O(1)-pixel early exit on real rendered scenes; detects solid single-colour frames and validates RGBA buffer length).
- `tools/bench/visual/runner.ts`: Added `assertNonUniformCapture(image, sceneId, adapterLabel)` and invoked it in `captureSceneOnPage` immediately after `decodePng(pngBytes)` — before both `updateBaselines` writes and baseline comparison (while preserving the diagnostic `.current.png` in `--out`). Because every failing scene returns `status: 'fail'`, neither baseline PNGs nor `baselines/manifest.json` are overwritten when a host captures solid/black frames.
- `tools/bench/visual/index.ts`: Exported `inspectUniformFrame`, `UniformFrameCheck`, and `assertNonUniformCapture`.
- `tools/bench/visual/README.md`: Documented the uniform/black compositor frame guard alongside the SwiftShader adapter requirement.
- `tools/bench/visual/visual.test.ts`: Added unit tests covering solid black, solid non-black, single differing pixel, and truncated RGBA buffers.

## Verification

- `pnpm --filter @arcward/tool-bench run lint` (Biome clean)
- `CI=true pnpm --filter @arcward/tool-bench exec vitest run visual/visual.test.ts`
- `CI=true pnpm check` on final commit before marking PR ready.
