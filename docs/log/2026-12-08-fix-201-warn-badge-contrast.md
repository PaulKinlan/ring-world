# Fix perf-hud WARN badge contrast over bright sky (#201)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Issue:** #201
- **Branch:** `antigravity/fix-201-warn-badge-contrast`

## Root cause

In `packages/ui/src/style.ts`, `.aw-badge[data-status="warn"]` used `color: var(--aw-warn)` (`#ffb866`) over `background: rgb(255 184 102 / 0.18)` inside `.aw-panel` (`rgb(10 13 20 / 0.78)`). Over a `#ffffff` sky, the composited background is `rgb(98, 87, 77)`, producing a WCAG contrast ratio of **4.09:1** (< 4.5:1 AA minimum for normal text).

## Changes

- `packages/ui/src/style.ts`: Updated `.aw-badge[data-status="warn"]` text color to `#ffe3ba` (matching the luminance/tint treatment of `.aw-badge[data-status="over"]` `#ffe0e0`), raising contrast over `#ffffff` sky to **5.64:1** (and **4.89:1** even under the top panel highlight gradient, **11.37:1** over `#000000`).
- `packages/ui/src/style.test.ts`: Added unit regression test parsing `UI_CSS` tokens/rules and verifying `ok`, `warn`, and `over` badges all meet `>= 4.5:1` WCAG AA contrast over both `#ffffff` and `#000000` backdrops.

## Verification

- `pnpm --filter @arcward/ui typecheck && pnpm --filter @arcward/ui lint && pnpm --filter @arcward/ui test`
- `node tools/check/src/cli.ts`
