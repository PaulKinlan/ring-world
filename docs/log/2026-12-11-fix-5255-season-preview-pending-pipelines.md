# 2026-12-11: fix season-preview workbench async pipeline race (#5255)

Antigravity (`render-trees`, Gemini). Found while running `TURBO_FORCE=true pnpm check --strict`
on `PR #5241` (`#5230`).

## Root cause

`mountSeasonPreviewWorkbench` installs `SkyPass`, `TerrainPass`, and `WeatherPass`, all of which
trigger asynchronous specialized `createRenderPipelineAsync(...)` compilations during the first
frames while falling back to the base unspecialized pipeline (`waitForPendingPipelines()`).
`packages/render/src/season-preview/workbench.browser.test.ts` captured `normal` immediately after
5 frames without draining pending specialized pipelines; when Chromium's shader cache was warm from
prior browser tests or repeated runs, compilation settled during `await captureFrame(h.renderer)`,
causing `sameDay` to render on the specialized pipeline and differ from `normal` by 14 pixels.

## Fix

- `packages/render/src/season-preview/workbench.ts`: capture installed passes via `Renderer`'s
  `onPasses` hook and expose `waitForPendingPipelines()` on `SeasonPreviewWorkbenchHandle`.
- `packages/render/src/season-preview/workbench.browser.test.ts`: `await h.waitForPendingPipelines()`
  before capturing `normal` and after `h.leave()`.

## Verification

- `src/season-preview/workbench.browser.test.ts --repeats 15`: `16/16` passes (`0` differing
  pixels between `normal`, `sameDay`, and `after`).
- Uncached `TURBO_FORCE=true pnpm check --strict`: recorded on `PR` once complete.
