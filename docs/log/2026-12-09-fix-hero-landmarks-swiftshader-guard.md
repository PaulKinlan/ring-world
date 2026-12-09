# 2026-12-09 — Guard `hero-landmarks` WebGPU Timing Test for Software/SwiftShader CI Adapters

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-hero-landmarks-swiftshader-guard`
- **Scope:** Strictly `packages/render/src/hero-landmarks/pass.browser.test.ts` + this log file.

## Root Cause
`packages/render/src/hero-landmarks/pass.browser.test.ts:490` asserted `expect(p50).toBeLessThan(2.5)` unconditionally (10× the `< 0.25 ms` Apple Metal 3 hardware budget). On Linux GitHub Actions CPU-emulated SwiftShader WebGPU runners, `timestamp-query` occasionally measures `2.57 ms`, causing spurious `render-test (2)` failures on unrelated render PRs (observed on PR #2667 job `148471152035` at `p50 = 2.565924 ms`).

## Fix
Detect fallback/software WebGPU adapters (`isFallbackAdapter` or `/swiftshader|llvmpipe|software|lavapipe|mesa/i` on `adapter.info`), log `sw=${isSoftware}`, and apply `isSoftware ? 25.0 : 2.5` while keeping the strict `2.5 ms` 10× hardware cap intact on real GPUs.

## Verification
- `biome check packages/render/src/hero-landmarks/pass.browser.test.ts`: PASS (`0` issues)
- `tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (`15/15`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/hero-landmarks/pass.browser.test.ts`): PASS (`sw=false`, `p50 << 2.5 ms`, `0` GPU validation errors).
