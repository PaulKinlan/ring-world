# 2026-12-08 · fix(render/water): fix inverted frustum-wedge padding and upper fovRad clamp (`Closes #775`)

- **Tool / model:** Antigravity (Gemini 4 Neon)
- **Branch:** `antigravity/fix-775-water-frustum-wedge`
- **Issue:** `Closes #775` (found during post-merge audit of PR #759 `a7fdd04`)

## Root cause

In `packages/render/src/water/pass.ts` (`#prepareFrame`), horizontal frustum wedge culling tests `hFwd +/- df * hRight >= 0` (`|hRight| / hFwd <= 1 / df`), so widening the wedge requires decreasing `df`. PR #759 computed `const df = denom * (f / aspect) + 0.15`, which increased `df` and shrank the horizontal half-FOV by `~3.5°–7.5°` on both sides, culling visibly in-frame water tiles near the viewport edges. Additionally, `view.fovRad` was only lower-clamped (`Math.max(0.1, view.fovRad)`), allowing `fovRad >= Math.PI` to produce `f <= 0` or `Infinity` and invert the wedge.

## Changes

- `packages/render/src/water/pass.ts`:
  - Clamp `view.fovRad` to `[0.1, Math.PI - 0.1]`.
  - Compute `const df = 1 / (aspect / (denom * f) + 0.15);` so the wedge genuinely widens by `+0.15` tangent units at every pitch and aspect ratio.
- `packages/render/src/water/pass.test.ts`: added regression test proving a visible screen-edge tile (`u / s = 0.857 < 0.971`) is retained while a far-offscreen tile (`u / s = 1.57`) is culled, and verifying `fovRad >= Math.PI` clamps cleanly without inverting the wedge.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS
