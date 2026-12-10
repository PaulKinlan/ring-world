# 2026-12-10 — Controls Hint Dismissed Storage Allow-List & MatchMedia Safety

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-controls-hint-storage-matchmedia-guards`
- **Scope:** `packages/ui/src/panels/controls-hint/{panel.ts,panel.test.ts}`

## What changed

1. **Allow-listed & bounded dismissed-hints storage (`panel.ts`):**
   - Exported `MAX_DISMISSED_STORAGE_CHARS = 4096`, `KNOWN_HINT_IDS`, and `parseDismissedHints(raw)`: rejects oversized/corrupted storage payloads before splitting and retains only valid known hint IDs on both load and save.
   - Wrapped `win.matchMedia('(pointer: coarse)')` and `MediaQueryList` listener attach/detach in `try/catch` so blocked/non-standard implementations never throw during mount or teardown.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-controls-hint`) and `overflow-wrap: anywhere` on `.aw-hint-text` (zero `!important`).
2. **Unit regression tests (`panel.test.ts`):**
   - Added pure-Node tests verifying `parseDismissedHints` allow-listing, oversized storage rejection, sanitized persistence on dismiss, throwing `matchMedia` isolation, and Clean View / wrap CSS rules.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/controls-hint/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 57/57 files, 249/249 PASS (`751 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/controls-hint/panel.browser.test.ts`: 4/4 PASS (`44 ms`)
