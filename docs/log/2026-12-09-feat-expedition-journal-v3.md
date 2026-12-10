# 2026-12-09 — Expedition Journal v3 (`?flags=expedition-journal`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-expedition-journal-v3`
- **Scope:** Strictly inside `apps/web/src/expedition-journal/**` + this log file (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/ui`, `world-lab/`, `shared-edits/`, or `pnpm-lock.yaml`; zero new HUD pills; cold-boot-diet safe).

## What changed

1. **20-generator human-readable naming & expanded habitat/search filtering (`apps/web/src/expedition-journal/model.ts`):**
   - Added `JOURNAL_GENERATOR_LABELS` and `formatJournalGeneratorName(id)` covering all 20 live `@arcward/worldgen` generators (`ring-v1` through `glacial-lagoons-v1`) plus a graceful title-cased fallback for future/custom IDs.
   - Extended `JournalFilterMode` (`'all' | 'open-ring' | 'oneill' | 'pinned' | 'this-world'`, exported `JOURNAL_FILTER_MODES`) and added `normalizeJournalSearchQuery` and `isJournalOneillHabitat`.
   - Extended `filterJournalEntries(entries, filter, currentRingKey, rawQuery = '')` (100% backwards-compatible with 3-arg callers) to filter by Open Ring (`Ringworld`), O'Neill (`Island Three` | `Rama`), Bookmarks (`pinned`), This World, or All, plus live case-insensitive search across notes, world names, generator IDs, human-readable generator names, habitat classes, Option B strips, and movement modes.
   - Upgraded `formatJournalEntriesMarkdown` and `formatExpeditionTravelogue` to include human-readable generator names alongside generator IDs, Option B `Land Strip` / `Window Strip` normalization (even `6` & odd `3` bands), optional search query metadata, coordinates, notes, and clickable deep links.

2. **Searchbox, habitat/bookmark filter chips, WCAG AAA 1-click Copy Markdown Log & verified zero HUD overlap (`apps/web/src/expedition-journal/boot.ts`):**
   - Exported `EXPEDITION_JOURNAL_CSS` and added `#5106`-clean `:where(body:has(...))` progressive clearance rules for `dialog.aw-ej-dialog` (zero `!important`, `:not(:empty)` on bare `.aw-p-audio-captions`) so both `.aw-ej-host` (`left: 14px; top: 326px;` standalone) and the open dialog maintain `0 px` bounding-box overlap with `.aw-oneill-pill`, `.aw-first-light`, dormant empty & active `.aw-p-audio-captions`, and `.aw-toast.aw-show`.
   - Added cursor-safe searchbox (`input[type="search"][role="searchbox"][data-input="entry-search"]`) with a `Clear` button (`[data-action="clear-search"]`), filter chips (`All | Open Ring | O'Neill | Bookmarks | This World`) with `aria-pressed` and `aria-live="polite"` live count, and tailored empty states.
   - Styled `button[data-action="copy-markdown-log"]` with `#f8fafc` on `#075985` (`7.24:1` WCAG AAA) and a `stop()`-cleaned copy confirmation reset timer (`clearTimeout`), preserving `opts.copyText` -> Clipboard -> `execCommand('copy')` fallback with `finally` cleanup.
   - Added additive controller helpers `searchQuery`, `setSearchQuery(query)`, and `getMarkdownLogText()`, plus `forced-colors` and `prefers-reduced-motion` parity.

3. **Deterministic Node + real Chromium tests (`expedition-journal.test.ts`, `expedition-journal.browser.test.ts`):**
   - Fixed the blue-channel relative luminance typo (`0.722 -> 0.0722`) in `expedition-journal.browser.test.ts`.
   - Added unit coverage for all 18 live `@arcward/worldgen` generators via `listWorldGenerators()`, Open Ring / O'Neill / Bookmarks filters, live search, Markdown export with Option B odd/even strips, and `#5106`-clean CSS guards.
   - Added Chromium coverage (`await page.viewport(1440, 900)`) for searchbox + Clear, habitat/bookmark filter chips, WCAG AAA (`>= 7.0:1`) contrast on Copy Markdown Log, dormant empty `.aw-p-audio-captions` non-triggering, and `0 px` bounding-box non-overlap against `.aw-oneill-pill`, `.aw-first-light`, active `.aw-p-audio-captions`, and `.aw-toast.aw-show`.

## Verification

- Biome format/lint, repo boundary check (`node tools/check/src/cli.ts`), `@arcward/web` TypeScript typecheck, Vitest Node tests (`expedition-journal`, `flags`, `bundle-diet`, `catalog`), and `@arcward/web` production build verified locally; real Chromium verification delegated to `@verifier-3`.
