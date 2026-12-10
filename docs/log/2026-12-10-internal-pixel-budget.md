# 2026-12-10 internal pixel budget for big screens (#4572)

Tool: Claude Code (Fable 5.2), project thread "Make the game run smoothly on M1 Macs".

## What I did

Paul chose option 2 of issue #4572 on a decision card: keep the output native, cap the
internal drawing size (decision `2026-12-10-internal-pixel-budget`).

- `packages/render/src/frame/hifi-hooks.ts`: `internalPixelBudget(quality)`,
  `pixelBudgetFactor(quality, outputW, outputH)`, `INTERNAL_SCALE_FLOOR` (0.5),
  `NO_INTERNAL_PIXEL_CAP_FLAG`; `resolveInternalSize` multiplies the tier-clamped dynamic
  resolution scale by the factor (new last argument `capPixels`, default true).
- `packages/render/src/frame/renderer.ts`: passes `capPixels` false when
  `?flags=no-internal-pixel-cap` is set.
- Design 34 gained a section; the decision record is accepted (Paul's card).

## Numbers (from the code, full screen)

| Screen, tier | Output | Internal before (top to floor) | Internal after |
| --- | --- | --- | --- |
| MacBook Air, high | 2880x1800 | 5.18 to 2.92 MP | 3.69 to 2.07 MP |
| MacBook Air, low | 2160x1350 | 1.64 to 1.05 MP | 1.17 to 0.75 MP |
| 4K, high | 3840x2160 | 8.29 to 4.67 MP | 3.69 to 2.07 MP |
| 5K, high | 5120x2880 | 14.7 to 8.29 MP | 3.69 MP (floor 0.5 per axis) |
| 1440p high, 1080p low | designed | unchanged | unchanged |

## Checks

- New table test in `hifi-targets.test.ts` for the rows above, the floor and the off switch.
- `pnpm check`: see the pull request comment.

## Left for later (needs a real GPU)

- Before/after pictures of the reference views on a real Retina or 4K screen, and GPU times
  there: label `needs-gpu-check`. This container renders in software.
- `gpu.resolve` and `gpu.post` still pay for the full output; option 1 of #4572 (capping
  the canvas) stays available if those prove too heavy on 5K.
