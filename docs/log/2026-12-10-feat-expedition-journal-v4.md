# 2026-12-10 — Expedition Journal v4: Live M3/M4/M5/M6 Passive Milestone Hooks, >=24 Generators, Multi-Tile Option B & Hygiene Parity

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-expedition-journal-v4`
**Owned files:** `apps/web/src/expedition-journal/**`, `docs/log/2026-12-10-feat-expedition-journal-v4.md`

## What changed

1. **Pure M3/M4/M5/M6 Passive Event Hooks & Cooldown/Dedup Tracker (`apps/web/src/expedition-journal/live-hooks.ts`):**
   - Added pure zero-DOM parsers (`parseJournalLiveEvent`) and clock-jump-safe cooldown/deduplication tracker (`createJournalLiveEventTracker`) covering all 8 live world events:
     - **M3:** `arcward:fauna-call`, `arcward:ecology`
     - **M4:** `arcward:transit-relay-repaired` (once per station per ring)
     - **M5:** `arcward:building-enclosure`, `arcward:gear-beacon-deployed` (once per beacon per ring), `arcward:dig-salvage-yield`
     - **M6:** `arcward:craft-flight-envelope` (aligned to all 5 live `#3410` regimes — `'surface-aero'` clears active flight state without spam; logs `'stratosphere-blend'`, `'exosphere-rcs'`, `'orbital-handoff'`, `'oneill-axial-lowg'`) and `arcward:system-space-render`
   - Caps auto-logged milestones per ring (`JOURNAL_MAX_AUTO_ENTRIES_PER_RING = 24`) with `60 s` per-key cooldown (`JOURNAL_DEFAULT_LIVE_COOLDOWN_MS = 60_000`) and full reset on `onRingChange` and `stop()`.
2. **Clean View, Capture-Phase Escape & Hotkey Hardening (`apps/web/src/expedition-journal/model.ts`):**
   - Added `isExpeditionJournalCleanViewActive(doc)` (checking `html.aw-clean`, `body.aw-clean`, and `.aw-ui.aw-clean`) and `shouldHandleExpeditionJournalEscape(e, doc, ownDialog)` guarding IME composition (`isComposing`/`keyCode === 229`), `repeat`, modifiers, `isEditableKeyTarget`, higher open `<dialog>`, and Clean View.
   - Updated `shouldIgnoreExpeditionJournalHotkey` to share `isExpeditionJournalCleanViewActive(doc)`.
3. **Controller Wiring & Forced-Colors Hygiene (`apps/web/src/expedition-journal/boot.ts`):**
   - Wired passive `doc` + `win` listeners for all 8 `JOURNAL_LIVE_EVENTS` deduplicated via `WeakSet<Event>` (`doc -> win` bubbling recorded once), logging concise entries directly into the existing journal drawer (zero new floating HUD pills), resetting tracker on `onRingChange`, and detaching all 16 listeners in idempotent `stop()`.
   - Added `body.aw-clean .aw-ej-host` Clean View CSS rule and upgraded `@media (forced-colors: active)` with `:hover:not(:disabled)`, `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), `[aria-pressed="true"]:focus-visible` (`Highlight`/`HighlightText`), `::placeholder` (`GrayText`), and `color: inherit` inner labels with zero `!important`.
   - Guarded focus restoration on dialog close against Clean View.
4. **Tests (`expedition-journal.test.ts`, `expedition-journal.browser.test.ts`):**
   - Added deterministic Node unit tests and real Chromium `1440×900` tests pinning `>= 24` live `listWorldGenerators()` parity + synthetic fallback `'unregistered-future-biome-v9'`, multi-tile `absS(pos)` (`ts0 > 0`) O'Neill Option B even `6` & odd `3` strip classification, all 8 live passive hooks + all 5 `#3410` regimes, `doc -> win` `WeakSet` dedup, cooldowns, `onRingChange` reset, `body.aw-clean` hide, Escape/IME/editable guards, forced-colors CSS parity, and full `stop()` detach.

## Verification

- `pnpm exec biome check apps/web/src/expedition-journal/` — 0 errors / 0 warnings.
- `node tools/check/src/cli.ts` — 17/17 repo checks PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/expedition-journal/expedition-journal.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `1440×900` `src/expedition-journal/expedition-journal.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
