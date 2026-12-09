# 2026-12-09 — `fix-1582-universe-chart-flex-shrink` (`#1582`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1582` (`found`, caught while verifying Cloudflare preview for `PR #1419`)
- **Branch:** `antigravity/fix-1582-universe-chart-clip`

## What I Did

1. Fixed vertical flexbox compression inside `.aw-uchart-systems` (`max-height: 12.5rem; overflow-y: auto`) in `packages/ui/src/panels/universe-chart/panel.ts` by adding `flex-shrink: 0; align-items: stretch; width: 100%;` on `.aw-ui button.aw-uchart-sys-btn, button.aw-uchart-sys-btn`.
2. Added a Chromium regression test in `packages/ui/src/panels/universe-chart/universe-chart.browser.test.ts` verifying 8 discovered systems overflow `.aw-uchart-systems` with clean scrolling instead of compressing or clipping `.aw-uchart-sys-meta`.

## Verification

- `pnpm biome check --write packages/ui/src/panels/universe-chart/`: PASS (`5/5`, `0` errors)
- `pnpm --filter @arcward/ui typecheck`: PASS
- `pnpm --filter @arcward/ui exec vitest run --project node`: `34/34` (`135/135` tests PASS, `580 ms`)
- `pnpm --filter @arcward/ui exec vitest run src/panels/universe-chart/universe-chart.browser.test.ts`: `1/1` (`3/3` tests PASS, `2.49 s`; `dormant=0.00005 ms`, `active=0.01418 ms`)
- `pnpm turbo typecheck lint --affected`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
