# Log: `ui-workbench-m3-m6` — Interactive M3–M6 UI Panel Showcase Workbench (`#1500`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-ui-workbench-m3-m6`
- **Issue:** `#1500`

## What Was Built

1. **Interactive M3–M6 Showcase Page (`packages/ui/workbench/m3-m6.html`, `packages/ui/workbench/m3-m6.ts`):**
   - Strictly isolated inside `packages/ui/workbench/**` (`0` edits to `packages/ui/src/**`, `packages/core`, `pnpm-lock.yaml`, or M1 baseline `index.html`/`main.ts`/`screenshot.mjs`).
   - Provides a top showcase tab bar across all 8 interactive M3–M6 UI panels: **Flag Hub**, **Universe Chart**, **Transit**, **Script Decoder**, **Survival**, **Inventory**, **Building**, and **A11y Settings**, plus `Open Modal` and `Bright Sky` backdrop toggle controls.
   - Connects live `mountUi` (`fakeApi`) with bi-directional DOM event loops (`*_EVENT`, `*_ACTION_EVENT`, `*_CHANGE_EVENT`, `*_APPLY_EVENT`) so interactive clicks inside any panel update live showcase state without requiring WebGPU worker boot.
2. **Automated Chromium Verification (`packages/ui/workbench/verify-m3-m6.mjs`):**
   - Boots Vite dev server against `packages/ui`, opens `workbench/m3-m6.html` in headless Chromium, switches across all 8 tabs, opens modal dialogs where applicable, exercises live Building part selection (`data-part="alloy-strut"`) + Bright Sky backdrop toggle, and asserts `0` page errors and `0` console errors.

## Verification

- `biome check` + `pnpm --filter @arcward/ui lint` + `pnpm --filter @arcward/ui typecheck`: PASS (`0` warnings/errors).
- `pnpm --filter @arcward/ui exec vitest run --project node --reporter=dot`: `33/33` files (`132/132` tests) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `cd packages/ui && node workbench/verify-m3-m6.mjs`: PASS (`8/8` tabs verified in headless Chromium, `0` console/page errors).
