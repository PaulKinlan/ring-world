# 2026-12-08 — Fix `#979`: core UI panel keyboard focus preservation (`e.detail > 0` blur), modal/modifier keydown guards, and post-`destroy()` teardown

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#979`
**Branch:** `antigravity/fix-979-ui-panels-a11y-teardown`

## Context

Focused a11y, focus/blur, NaN-display, and `destroy()` teardown audit across all 11 untouched core UI panels (`compass`, `mode`, `time`, `perf-hud`, `ring-picker`, `touch-controls`, `controls-hint`, `discovery-toast`, `errors`, `telemetry-notice`, `waypoints` — 100% disjoint from all open PRs).

## Fixes

1. **WCAG 2.4.7 keyboard focus preservation (`mode/panel.ts`, `perf-hud/panel.ts`):**
   - Restricted `.blur()` on Walk/Fly, `/10`/`10×`, fly speed presets, transport hops, and perf-HUD quality tier buttons strictly to pointer clicks (`if (e.detail > 0) btn.blur()`), preserving `#327` Space-to-ascend after mouse clicks while keeping keyboard focus intact on `Enter`/`Space` activation (`e.detail === 0`).
2. **Modal & modifier guards on `mode` window `keydown` (`mode/panel.ts`):**
   - Ignored `ctrlKey`/`metaKey`/`altKey` combos and any open modal `dialog[open]` before clearing the selected fly speed preset.
3. **Post-`destroy()` guards & `time` edge cases (`mode`, `perf-hud`, `time`, `touch-controls`, `ring-picker`, `errors`):**
   - Added `destroyed` guards across button clicks, input/pointer listeners, `records()`, and `render()` in `time`, `touch-controls`, `ring-picker` (tour/orrery buttons), `mode`, `perf-hud`, and `errors` (added missing `destroy()` method on `errors/panel.ts`).
   - Cleared `dragging`/`dragPointerId` in `time/panel.ts:destroy()`, sanitized non-finite `item.leadS` in `spectaclesKey()`, and wrapped `state.dayFraction` in summary fallback `formatDayClock(wrapDayFraction(state.dayFraction))`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/ui lint`: PASS (`90` files, `0` issues)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/mode/panel.browser.test.ts src/panels/perf-hud/panel.browser.test.ts src/panels/time/panel.browser.test.ts src/panels/touch-controls/panel.browser.test.ts src/panels/ring-picker/panel.browser.test.ts src/panels/errors/panel.browser.test.ts`: PASS (`6/6` files, `50/50` tests in `3.58s`)
