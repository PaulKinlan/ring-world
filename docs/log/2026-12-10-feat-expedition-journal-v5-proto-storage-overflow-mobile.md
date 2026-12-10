# 2026-12-10 — Expedition Journal v5 Hardening & Stale `<dialog>` `'close'` CI-Flake Fix

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-expedition-journal-v5-proto-storage-overflow-mobile`
- **Scope:** `apps/web/src/expedition-journal/{boot.ts,model.ts,live-hooks.ts,expedition-journal.test.ts,expedition-journal.browser.test.ts}` + this log.

## Root-Cause Bug Fixed (CI Flake `#6486` / `expedition-journal.browser.test.ts:447`)
In real Chromium, closing an HTML `<dialog>` via `dialog.close()` (e.g., pressing Escape) queues an **asynchronous** `'close'` task. When `setOpen(true)` synchronously called `dialog.showModal()` before that queued task ran, the stale `'close'` event fired on the next event-loop turn (during `await page.viewport(390, 844)`), invoking `onDialogClose` -> `handlers.onClose()` -> `setOpen(false)` and shutting the newly reopened dialog (`dr.width === 0` at `expedition-journal.browser.test.ts:447`). Guarding `onDialogClose` with `if (dialog.open) return;` ignores stale queued `'close'` events when the dialog is already reopened while preserving genuine external/native `dialog.close()` state sync.

## Hardening Applied
1. **`boot.ts`:**
   - Guarded `onDialogClose` with `if (dialog.open) return;`.
   - Wired `resolveExpeditionJournalOrigin` + protocol-relative `//` guard into `buildDeepLink()`.
   - Filtered cross-tab `storage` listener by `ev.storageArea` when non-null.
   - Upgraded height clamps to `dvh`, added `overflow-wrap: anywhere` on `.aw-ej-title`/`.aw-ej-entry-tag`/`.aw-ej-status`, and raised `@media (max-width: 640px)` touch targets to `min-height: 36px` (zero `!important`).
2. **`model.ts`:**
   - Exported `MAX_EXPEDITION_JOURNAL_STORAGE_BYTES = 131_072`, `MAX_EXPEDITION_JOURNAL_RINGS = 64`, `MAX_EXPEDITION_JOURNAL_LABEL_CHARS = 96`, `sanitizeExpeditionText`, `resolveExpeditionJournalOrigin`, `sanitizeExpeditionDeepLinkUrl`, `wrapExpeditionAbsS`, and `wrapExpeditionDeltaS`.
   - Enforced pre-`JSON.parse` byte cap, `!Array.isArray`, `Object.hasOwn`, `isSafeRingStoreKey`, null-prototype `Object.create(null)`, and 64-ring bound across `loadJournalStore`/`sanitizeRecord`/`sanitizeEntry`.
   - Blocked `javascript:`/`file:`/`data:`/`//` deep-link URLs in both `createJournalEntry` and `sanitizeEntry`.
   - Wired overflow-safe `wrapExpeditionAbsS` and `wrapExpeditionDeltaS` (`TILE_BASE_M` modular fallback for `ts0 = 1e305` / `s = 1e308`) into `resolveJournalStripLabel`, `createJournalEntry`, and `stepExpeditionRecord`.
3. **`live-hooks.ts`:**
   - Exported `MAX_JOURNAL_LIVE_LABEL_CHARS = 80` and zero-regex C0/DEL/C1 stripper `sanitizeJournalLiveLabel`.
   - Enforced `Object.hasOwn` plain-object reads across all 8 passive event parsers (`fauna`, `ecology`, `transit`, `shelter`, `beacon`, `salvage`, `flight`, `space`).

## Verification
- `./node_modules/.bin/biome check apps/web/src/expedition-journal/`: **5 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/expedition-journal/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 12/12 PASS (`992 ms`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/expedition-journal/expedition-journal.browser.test.ts`): **1/1 file, 1/1 PASS (`73 ms`)**
- `vite build` (`apps/web`): **PASS (`2,179` modules, `1.18 s`)**
