# 2026-12-10 — Cohesive 3-Panel Settings & Switchers Bundle (`ui/{flag-hub,a11y-settings,world-lab}`)

**Agent:** `m2-world` (`antigravity gemini-4-neon`)
**Branch:** `antigravity/fix-ui-flaghub-a11y-worldlab-bundle-guards`

## What changed
Hardened three sibling configuration, accessibility & world-switcher dialog panels inside `packages/ui/src/panels/{flag-hub,a11y-settings,world-lab}/**` in one cohesive PR (per `#6694`):

1. **`packages/ui/src/panels/flag-hub/{types,panel,flag-hub.test}.ts`:**
   - Fixed `TypeError` crashes in `normalizeEntries`, `normalizePresets`, and `normalizeWorkbenches` when array items are `null`/arrays or carry non-string `label`/`description`/`summary`/`pkg`.
   - Added `own()` (`Object.hasOwn`), `!Array.isArray`, `MAX_FLAG_HUB_ITEMS = 256`, `MAX_FLAG_HUB_TEXT_LEN = 200`, zero-regex C0/DEL/C1 control-char stripping, and non-string guards in `sanitizeWorkbenchHref`, `normalizeFlagToken`, and `parseFlagsQuery`.
   - Added 5th Clean View selectors (`.aw-clean .aw-panel.aw-p-flag-hub` & `.aw-clean dialog.aw-flaghub-dialog`) + `100dvw` dialog clamp, guarded `apply()` and `onFlagHubEvent()` against arrays/prototype-walk, and wrapped `emitApply`, `dialog.close()`, and document listeners in `try/catch`.

2. **`packages/ui/src/panels/a11y-settings/{types,panel,a11y-settings.test}.ts`:**
   - Added `own()` (`Object.hasOwn`), `!Array.isArray`, `-0 -> 0` normalization across `clampA11yScale`/`clampCaptionScale`/`clampGain`, and `MAX_A11Y_STORAGE_BYTES = 4096` cap in `loadA11yPreferences`.
   - Fixed throwing `win?.localStorage` access in sandboxed iframes via `readSafeStorage(win)` wrapped in `try/catch`.
   - Added 5th Clean View selector (`.aw-clean .aw-panel.aw-p-a11y-settings`) + `100dvw` dialog clamp, upgraded `#aw-a11y-settings-style` to `WeakMap`-ref-counted `acquireStyle`/`releaseStyle` with `ownsStyle` cleanup in `destroy()`, and isolated event/pointerLock/dialog hooks in `try/catch`.

3. **`packages/ui/src/panels/world-lab/{types,panel,panel.test}.ts`:**
   - Added `own()` (`Object.hasOwn`), `!Array.isArray`, `MAX_WORLD_LAB_GENERATORS = 128`, zero-regex C0/DEL/C1 control-char stripping, and finite/overflow clamping in `formatCylinderPhysicsReadout`.
   - Fixed missing Clean View parity in `WORLD_LAB_CSS` (added missing `.aw-clean` and `body.aw-clean` selectors -> all 5 Clean View selectors present, zero `!important`), switched dialog width to `100dvw`, added `el.closest('.aw-clean')` & `doc.body.classList.contains('aw-clean')` to `isClean()`, and isolated document listeners/`READY` dispatch in `try/catch`.

## Verification & Measurements
- `./node_modules/.bin/biome check packages/ui/src/panels/flag-hub/ packages/ui/src/panels/a11y-settings/ packages/ui/src/panels/world-lab/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- FULL `@arcward/ui` Node Vitest (`--project node`): **60/60 files, 276/276 PASS (`1.00 s`)**
- Real Chromium Vitest (`--project chromium-isolated` `flag-hub`, `a11y-settings`, `world-lab`): **3/3 files, 7/7 PASS (`1.77 s`)**:
  - `a11y-settings`: `dormant=0.00003 ms` (budget `0.010 ms`), `active=0.00737 ms` (budget `0.150 ms`)
  - `flag-hub`: `dormant=0.00112 ms` (budget `0.020 ms`), `active=0.01490 ms` (budget `0.200 ms`)
  - `world-lab`: `panel.browser.test.ts` PASS (`221 ms`)
