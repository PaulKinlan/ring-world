# 2026-12-10 — `sim/journal` (Centennial `#100`): Option B Glass-Bay Province Exclusion, Land-Strip Snapping, Overflow-Safe Wrap & Snapshot/Author Hygiene

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-journal-optionb-hygiene-polish`
- **Refs:** `#1109`, `#2219`

## What changed

Strictly inside `packages/sim/src/journal/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, or other packages):

1. **Pure `@arcward/core`-only Option B & overflow-safe leaf ([`packages/sim/src/journal/option-b.ts`](../../packages/sim/src/journal/option-b.ts), [`packages/sim/src/journal/public.ts`](../../packages/sim/src/journal/public.ts)):**
   - Added zero-circular-import `JOURNAL_OPTION_B_WINDOW_MARGIN = 0.04`, `resolveJournalOptionBBandPairs` (even `6 -> 3`, odd `3 -> 3`, omitted/`NaN` `bands` on `ends: 'caps'` + `oneill-banded-v1` -> `3`, Option A `bands < 2` / open -> `0`), overflow-safe `wrapJournalAbsS`, `normaliseJournalPosSafe`, `isJournalPosOnOptionBWindow`, and zero-alloc `snapJournalPosToLandStripInto`.
2. **Option B glass-bay province exclusion & nullish guards ([`packages/sim/src/journal/state.ts`](../../packages/sim/src/journal/state.ts)):**
   - Excluded O'Neill Option B transparent glass bays from `recordWorldProvinceVisit` (returning `null` cleanly since glass bays have no terrestrial provinces).
   - Hardened `fieldJournalEnabled`, `stepFieldJournal`, `recordWorldJournalEntry`, and `recordWorldProvinceVisit` against nullish `world` / `req` inputs while preserving zero-alloc `stepFieldJournal` hot-path performance.
3. **Author, entry ID, overflow-safe pos & `Object.hasOwn` snapshot hardening ([`packages/sim/src/journal/log.ts`](../../packages/sim/src/journal/log.ts)):**
   - Blocked prototype-polluting author strings (`__proto__`, `constructor`, `prototype`, case-insensitive) in `sanitizeAuthor` -> `'local'`.
   - Rejected C0/DEL control characters (`< 0x20` / `0x7f`) in `isValidEntryId`.
   - Upgraded `clonePos` to overflow-safe `normaliseJournalPosSafe`.
   - Guarded `recordEntry` against nullish `req` and `queryEntries` against nullish `filter`.
   - Enforced `Object.hasOwn` across snapshot envelope and entry fields in `importSnapshot` so inherited prototype properties cannot spoof schema fields.
4. **Regression tests ([`packages/sim/src/journal/journal.test.ts`](../../packages/sim/src/journal/journal.test.ts)):**
   - Added coverage for Option B band normalization, land-strip snapping, glass-bay province exclusion, prototype author sanitization, nullish req/filter/world guards, control-char entry ID & inherited-prototype snapshot rejection, and overflow-safe huge-`ts0` wrap precision.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/journal/`: **8 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/journal/`: **1/1 file, 7/7 PASS** (`idle = 0.017 us/tick`, `active(512) = 0.100 us/tick` vs `5 us / 50 us` budgets).
- `node tools/check/src/cli.ts`: **17/17 PASS**.
