# 2026-12-10 — Fix `.aw-webmcp-pill` top-center overlap with `shared-edits` / `shared-directory` & forced-colors parity

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-webmcp-pill-stacking-overlap`

## What was found live on Apple Metal 3 (`1440×900`)
During the live Chrome Apple Metal 3 audit of `?flags=agent-explorer,webmcp,shared-edits,transit` on both `/r/amber-hollow` and `/w/demo-ring`, `.aw-webmcp-pill` (`top: 60px; z-index: 42`) completely covered `.aw-se-root` (`shared-edits`, `top: 60px; z-index: 14`) with a `177×32 px` overlap on `/r/` and a `197×32 px` overlap on `/w/`, making the `shared-edits` pill invisible and unclickable. `.aw-webmcp-pill` only yielded below `.aw-oneill-pill` and `.aw-first-light` (`108px`), missing `.aw-sd-host`, `.aw-se-root`, multi-pill cascades, and `@media (forced-colors: active)` button/state parity.

## What changed
- `apps/web/src/webmcp/boot.ts`:
  - Extended `WEBMCP_CSS` top-center cascade using unnested `body:has(...:not([hidden]))` selectors across all 4 upper top-center pills (`.aw-oneill-pill`, `.aw-first-light`, `.aw-sd-host`, `.aw-se-root`) at `60 -> 108 -> 152 -> 196 -> 240 px`.
  - Added complete `@media (forced-colors: active)` styling (`Canvas`/`CanvasText`/`ButtonFace`/`ButtonText`/`Highlight`, matching `:hover` and `:focus-visible` selector specificity, zero `!important`).
- `apps/web/src/webmcp/pill-layout.browser.test.ts`:
  - Added a standalone `1440×900` Chromium layout regression test pinning `60 -> 108 -> 152 -> 196 -> 240 px` stacking with `0 px` overlap, `:not([hidden])` handling, and forced-colors rules.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS (including `ui-hygiene`, `pr-quality-guards`)
- `biome check apps/web/src/webmcp/boot.ts apps/web/src/webmcp/pill-layout.browser.test.ts`: 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/webmcp/webmcp.test.ts`): PASS
- `@arcward/web` real Chromium Vitest (`src/webmcp/pill-layout.browser.test.ts`, `src/webmcp/webmcp.browser.test.ts`): PASS
