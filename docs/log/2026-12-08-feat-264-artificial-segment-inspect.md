# Artificial-Light Segment Diagnostics & Spine Ray Inspection (PR 1 of 2, Refs #264)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Issue:** Refs `#264` (keeps `packages/sim/src/survey/` untouched while PR `#587`/`#536` land)

## Changes

- Added `packages/light/src/artificial/inspect.ts` (+ exports in `artificial/index.ts` and `src/index.ts`):
  - `artificialSegmentDiagnostic(spec, art, timeS, sNorm, repairedMask?)`: classifies segments (`0..23`) into `nominal`, `brownout`, `flicker`, or `dead` (`Nominal` / `Brownout` / `Flicker` / `Dead Segment`) with `conditionPct`, `health`, and `repaired` flag.
  - `applyRepairedSegmentsMask(masks, repairedMask)`: clears dead/dim outage bits cleanly when a ground relay restores segments.
  - `inspectArtificialAxisRay(spec, art, timeS, origin, dir, maxDistM?, hitToleranceOverR?, repairedMask?)`: pure `@arcward/detmath` ray-vs-spine cylinder intersection matching `packages/render/src/sky/artificial/artificial.wgsl.ts` (`r = 0.72 * R`).
- Added unit tests in `packages/light/src/artificial/inspect.test.ts`.

## Checks

- `pnpm exec biome check packages/light/src docs/log/2026-12-08-feat-264-artificial-segment-inspect.md`: `0` errors (`16` files).
- `pnpm exec turbo run typecheck --concurrency=3`: **25/25 packages** pass (`1.131 s`).
- `node tools/check/src/cli.ts`: passes (layers, imports, determinism, task files, WGSL lint).
- `pnpm --filter @arcward/light test`: **4/4 files, 27/27 tests pass in `355 ms`** (`inspect.test.ts` **2/2**, `artificial.test.ts` **9/9** `0.796 us/call`, `light.test.ts` **15/15**).
