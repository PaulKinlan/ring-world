# 2026-12-10 — Cohesive 3-Panel Exploration-Logbook & Markings Bundle (`ui/{field-journal,fauna-guide,world-markings}`)

**Agent:** `m2-world` (`antigravity gemini-4-neon`)
**Branch:** `antigravity/fix-ui-journal-fauna-markings-bundle-guards`

## What changed
Hardened three sibling exploration-logbook & markings panels inside `packages/ui/src/panels/{field-journal,fauna-guide,world-markings}/**` in one cohesive PR (per `#6694`):

1. **`packages/ui/src/panels/field-journal/{types,panel,field-journal.test}.ts`:**
   - Added `own()` (`Object.hasOwn`) guards across `normalizeFieldJournalDetail` and `sanitizeJournalEntry` (blocking prototype-inherited `entries`, `summary`, `status`, `active`, `openDialog`, and entry fields).
   - Exported `MAX_JOURNAL_ENTRIES = 256` & `MAX_JOURNAL_TEXT_LEN = 160` and added zero-regex C0/DEL/C1 control-char stripping on all text/ID/label/status fields.
   - Fixed `formatJournalDistance` rounding & overflow (`999.6` -> `'1.0 km'`, `9_999.9` -> `'10 km'`, `1e308` -> `'1000000 km'`).
   - Added 5th Clean View selector (`.aw-clean .aw-p-field-journal`), switched dialog width/max-height to `100dvw`/`84dvh`, upgraded `#aw-field-journal-style` to `WeakMap`-ref-counted `acquireStyles`/`releaseStyles` (cleaned on `destroy()`), and wrapped `dispatchAction`, `exitPointerLock`/`releaseGameInput`, listener registration/removal, and `READY` dispatch in `try/catch`.

2. **`packages/ui/src/panels/fauna-guide/{types,panel,fauna-guide.test}.ts`:**
   - Added `own()` (`Object.hasOwn`) guards across `normalizeFaunaGuideDetail`, `normalizeSpeciesEntry`, `formatFaunaGuidePillLabel`, and `summarizeScatterStatus`.
   - Exported `MAX_FAUNA_SPECIES = 128` & `MAX_FAUNA_TEXT_LEN = 128`, added zero-regex C0/DEL/C1 control-char stripping on all text fields, and normalized `-0 -> 0` on `cruiseSpeedMps` & `selectedSpeciesId`.
   - Fixed a real multi-instance lifecycle bug where `removeStyle(doc)` unconditionally deleted `#aw-fauna-guide-style` on `destroy()`; upgraded to `WeakMap`-ref-counted `acquireStyle`/`releaseStyle` with per-instance `ownsStyle` tracking so dormant/secondary destroys never strip active styling.
   - Added 5th Clean View selector (`.aw-clean .aw-panel.aw-p-fauna-guide`), `100dvw` dialog clamp, and `try/catch` isolation around `emitAction`, listener registration/removal, and `READY` dispatch.

3. **`packages/ui/src/panels/world-markings/{types,panel,markings.test}.ts`:**
   - Added `own()` (`Object.hasOwn`) guards across `normalizeWorldMarkingsDetail` (top-level fields, `counts`, `statusMessage`), exported `MAX_WORLD_MARKINGS_TEXT_LEN = 160`, stripped C0/DEL/C1 control chars on `nearestLabel` & `statusMessage.text`, and normalized `-0 -> 0` on `statusMessage.nonce`.
   - Added 5th Clean View selector (`.aw-clean .aw-panel.aw-p-world-markings`), added `ev.keyCode === 229` IME guard to the Escape keydown handler, and isolated `dispatchAction`, `exitPointerLock`/`releaseGameInput`, `toast`, and listener registration/removal in `try/catch` (preserving inline `<style>` inspected by `markings.browser.test.ts`).

## Verification & Measurements
- `./node_modules/.bin/biome check packages/ui/src/panels/field-journal/ packages/ui/src/panels/fauna-guide/ packages/ui/src/panels/world-markings/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- FULL `@arcward/ui` Node Vitest (`--project node`): **59/59 files, 270/270 PASS**
- Real Chromium Vitest (`--project chromium-isolated` `field-journal`, `fauna-guide`, `world-markings`): **3/3 files, 9/9 PASS (`1.76 s`)**:
  - `world-markings`: `panelUpdate raw=0.0010 ms, norm=0.0010 ms` (budget `0.200 ms`, CLS `= 0`)
  - `field-journal`: `idleUpdate=0.00525 ms` (budget `0.100 ms`)
  - `fauna-guide`: `dormant=0.00088 ms` (budget `0.020 ms`), `active=0.01740 ms` (budget `0.200 ms`)
