# 2026-12-09: Ground daylight post auto-exposure keyValue and use exact sRGB EOTF (#1073)

**Tool / Model:** `antigravity gemini-4-neon`  
**Issue:** `#1073` (`bug`, `found`, `size-S`)  
**Branch:** `antigravity/fix-1073-post-exposure-srgb`

## Root causes addressed
1. **`packages/render/src/post/exposure.ts`:** Lowered `DEFAULT_EXPOSURE_CONFIG.keyValue` from `0.48` to `0.34` (~0.5 EV deeper) so hillside meadows and cliffs (`~0.15–0.20` linear) stay rich and grounded instead of auto-boosting `> 3×` into washed-out pastel when terrain fills the frame, while preserving sunlit cloud/sky headroom and bounded night dark-adaptation (`maxExposure ≈ 1.79`).
2. **`packages/render/src/post/tonemap.wgsl` & `tonemap.ts`:** Replaced `pow(c, 1/2.2)` in the `GAMMA_ENCODE = true` path (non-`-srgb` swapchains such as `bgra8unorm` on macOS Chrome) with the exact IEC 61966-2-1 sRGB EOTF (`linearToSrgb` / `linearToSrgbChannel`, matching `frame/tonemap.ts` and hardware `-srgb` swapchains). Eliminates `+23–80%` milky shadow lift and restores exact parity between `bgra8unorm` and `-srgb` targets.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `@arcward/render` `typecheck`, `lint`, Node Vitest (`src/post/`), Chromium WebGPU (`src/post/pass.browser.test.ts`, `src/frame/hifi.browser.test.ts`): PASS
- `pnpm bench --visual --hardware` (`1920×1080`, Apple Metal 3): `4/4` PASS
