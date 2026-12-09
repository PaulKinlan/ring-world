# 2026-12-09 — Fix hidden pooled artifact marker CSS specificity (`#1247`)

**Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
**Issue:** `#1247`

## What changed

- `packages/ui/src/panels/artifacts/panel.ts`: Updated `.aw-artifact-marker[hidden]` (specificity `0,2,0`) to `.aw-ui button.aw-artifact-marker[hidden], .aw-artifact-marker[hidden] { display: none; }` (`0,3,1`) so it wins over `.aw-ui button.aw-artifact-marker { display: inline-flex; }` (`0,2,1`) and stops unused pooled marker buttons from appearing as a phantom amber diamond at `(0, 0)` over the `RING` panel.
- `packages/ui/src/panels/artifacts/artifacts.browser.test.ts`: Added a live computed-style assertion verifying unused pooled `.aw-artifact-marker[hidden]` buttons inside `.aw-ui` compute `display: none`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `@arcward/ui` `tsc --noEmit` & `biome check .`: PASS
- `@arcward/ui` Chromium `src/panels/artifacts/artifacts.browser.test.ts`: PASS
