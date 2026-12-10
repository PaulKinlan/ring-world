# 2026-12-09 — Fix #3061 (web/collector): oneill-cylinder, controls-guide, and collector MCP compare-brief

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Refs:** `#3061` (follow-up for `#3003`, `#3009`, and `#3013`; `apps/web/src/flag-hub/` intentionally untouched while open `#3143` owns it)
- **Branch:** `antigravity/fix-3061-oneill-cylinder-controls-guide-collector-mcp`

## What changed

1. **`apps/web/src/oneill-cylinder/{boot.ts,boot.browser.test.ts}` (`#3003`):**
   - Split `@media (forced-colors: active)` into `Canvas`/`CanvasText` containers/badges/text (including `(0,2,0)` `.aw-oneill-strip-badge[data-strip-kind=...]`), `ButtonFace`/`ButtonText` interactive buttons/links matching `(0,3,0)` `:hover:not(:disabled)` and `:focus-visible`, `Highlight`/`HighlightText` active/accent states (`[aria-pressed="true"]`, `[aria-expanded="true"]`, `[aria-current="page"]`, `.aw-oneill-action--accent` with matching `:hover:not(:disabled)`/`:hover`/`:focus-visible`), `GrayText` `:disabled`, and `2px solid Highlight` `:focus-visible`.
   - Added Chromium CSSOM verification in `boot.browser.test.ts`.
2. **`apps/web/src/controls-guide/{boot.ts,controls-guide.browser.test.ts}` (`#3009`):**
   - Matched all base `:hover`/`:focus-visible` specificities (up to `(0,3,2)` and `(0,4,2)` on `[aria-pressed="true"]`) inside `@media (forced-colors: active)` and switched `dialog.aw-cg-dialog input.aw-cg-search-input` to `Field`/`FieldText` with `GrayText` placeholder (`opacity: 1`).
   - Added Chromium CSSOM verification in `controls-guide.browser.test.ts`.
3. **`apps/collector/src/mcp/{compare-brief.ts,compare-brief.test.ts}` (`#3013`):**
   - Replaced stray `startPos` with canonical `pos` in the emitted `plan_route(...)` JSON payload (`compare-brief.ts:445`) so it strictly conforms to `plan_route`'s `additionalProperties: false` schema in `tools.ts`.
   - Added unit + live `handleMcp` execution test asserting every key in emitted `plan_route(...)` payloads matches `MCP_TOOLS` `plan_route` schema (`0` `startPos`) and executes cleanly.

## Verification

- `pnpm exec biome check apps/web/src/oneill-cylinder/ apps/web/src/controls-guide/ apps/collector/src/mcp/compare-brief.{ts,test.ts}` — `10/10` PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` & `pnpm --filter @arcward/collector exec tsc --noEmit` — `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/oneill-cylinder/boot.test.ts src/controls-guide/controls-guide.test.ts` — `16/16` PASS
- `pnpm --filter @arcward/collector exec vitest run src/mcp/compare-brief.test.ts` — `5/5` PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/oneill-cylinder/boot.browser.test.ts src/controls-guide/controls-guide.browser.test.ts` — `2/2` PASS (`1.31s`)
- `node tools/check/src/cli.ts` — `16/16` PASS
- `pnpm --filter @arcward/web build` — `1,869` modules built cleanly
