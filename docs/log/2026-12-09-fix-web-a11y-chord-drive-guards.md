# 2026-12-09 — Web `a11y-settings` & `chord-drive` Hardening

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `m2-audio`)
- **Branch:** `antigravity/fix-web-a11y-chord-drive-guards`
- **Scope:** Strictly inside `apps/web/src/{a11y-settings/{boot.ts,boot.test.ts},chord-drive/{boot.ts,chord-drive.test.ts}}` (zero `packages/core` or `pnpm-lock.yaml` edits; `weather-terminator/` untouched for PR #1883).

## Summary of Changes

1. **`apps/web/src/a11y-settings/boot.ts`**:
   - Guarded nullish `opts` and `app?.spec`.
   - Isolated `opts.onApplyPreferences`, `doc.dispatchEvent`, DOM root token/attribute mutations, and every `stop()` teardown step via `safeCall()` so a throwing callback or listener never leaks listeners or leaves stale `data-aw-soften-flashes` / `data-aw-reduced-motion` / `--aw-caption-scale` tokens.
2. **`apps/web/src/chord-drive/boot.ts`**:
   - Fixed `shouldIgnoreChordHotkey()` stub-document bug (`doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `true` when `querySelector` was absent), added nullish `e`/`doc` guards, and honored `.aw-ui[hidden]`.
   - Wrapped `pos.ts0` component-wise modulo `tiles` in `sampleTargetGround()` to prevent `1e308` overflow.
   - Fixed backward-clock bugs on `lastAbortNoticeMs` (`abortElapsed >= 0 && abortElapsed < 2_500`) and `lastFlightTelemetrySentMs` (`telemetryElapsed < 0 || telemetryElapsed >= 50`).
   - Guarded nullish `opts`/`plan`/`look`/`next`, degenerate `circumferenceM <= 0`, throwing `nowMs`/`getGroundHeightM`/`getSectorName`/`ringContext`/`obs.event`/`doc.dispatchEvent`, and isolated every `stop()` teardown step.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS**
- `./node_modules/.bin/biome check apps/web/src/a11y-settings apps/web/src/chord-drive`: **PASS** (`4` files, `0` issues)
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: **PASS** (`0` errors)
- `./node_modules/.bin/vite build apps/web`: **PASS**
- Node tests (`src/a11y-settings/boot.test.ts`, `src/chord-drive/chord-drive.test.ts`): **2/2 files, 13/13 tests PASS** (`1.10 s`; `a11y-settings onChange = 0.00059 ms/event` vs `0.50 ms`, `chord-drive sampleNow = 0.00028 ms/call` vs `0.05 ms`).
