# 2026-12-08 — Fix `#577`: `worldgen-notable-features` debug overlay bounds, badge placement, and `z-index`

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Issue:** `#577` (`bug(web): worldgen-notable-features debug overlay badge covers RING header and clips right-edge labels`)
- **Branch:** `antigravity/fix-577-notable-features-overlay` (branched from `origin/main`)

## What changed

- [`apps/web/src/flags/worldgen-notable-features.ts`](../../apps/web/src/flags/worldgen-notable-features.ts):
  - Lowered overlay canvas stacking order from `z-index: 12` to exported `OVERLAY_Z_INDEX = 5`, strictly below `.aw-ui`'s `z-index: 10` (`packages/ui/src/style.ts:33`) so leader lines, marker dots, and callouts stay underneath the interactive `RING`, `TIME`, and `PRIVACY` HUD panels.
  - Added exported `clampFeatureLabelPos(anchorX, anchorY, boxW, cssW, cssH)` (with `Math.ceil` measured text widths and floored max edges) clamping feature callouts inside `[8, max(8, floor(cssW - boxW - 8))]` horizontally and `[17, max(17, floor(cssH - 17))]` vertically (`8 px` margin around the `18 px` box).
  - Added exported `computeBadgeRect(badgeW, cssW, cssH)` positioning the `notable-features` density summary badge centered along the bottom edge (`12 px` above the bottom margin, clamped cleanly on narrow viewports), clear of all four corner `.aw-area` HUD panels and any top-center compass strip.
- [`apps/web/src/flags/worldgen-notable-features.test.ts`](../../apps/web/src/flags/worldgen-notable-features.test.ts): added unit tests covering edge clamping (left, right, top, bottom, oversized label, fractional width), bottom-center badge placement (desktop `1280×720` and narrow `320 px` clamp), and `0 <= OVERLAY_Z_INDEX < 10`.
- [`apps/web/src/flags/worldgen-notable-features.browser.test.ts`](../../apps/web/src/flags/worldgen-notable-features.browser.test.ts): asserted `Number(overlay.style.zIndex) < 10` on the mounted overlay canvas.

## Verification

- `npx biome check` on the 3 modified files — pass (0 errors/warnings).
- `pnpm --filter @arcward/web exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/worldgen-notable-features.test.ts` — **4/4 passed** in `403 ms`.
- `pnpm --filter @arcward/web build` — pass (`353 ms`).
- Browser suite `src/flags/worldgen-notable-features.browser.test.ts` covered by Linux CI `check` workflow.
