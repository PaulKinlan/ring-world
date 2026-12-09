---
id: field-journal
title: "Expedition Field Journal & Ring-Scale Photo-Survey Logbook (#1109)"
milestone: M2
wave: 14
package: packages/sim
owns:
  - packages/sim/src/journal/**
  - packages/sim/src/index.ts                    # additive re-exports only
  - packages/ui/src/panels/field-journal/**      # dormant Expedition Field Journal panel unless flag active
  - packages/ui/src/index.ts                     # additive re-exports only
  - apps/web/src/journal/**                      # private OPFS/IDB store & event capture bridge
  - apps/web/src/flags/field-journal.ts
  - apps/web/src/flags/field-journal.test.ts
  - apps/web/src/flags/field-journal.browser.test.ts
depends_on:
  - core-contracts
  - sim-core
  - sim-atlas
  - survey-pointer
  - app-atlas-store
  - ui-onboarding-and-privacy
critical_path: false
size: M
design:
  - 07-world-addresses.md
  - 20-core-loop.md
  - 22-multiplayer.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Give explorers a private, deterministic **Expedition Field Journal & Ring-Scale Photo-Survey Logbook** behind `?flags=field-journal` (`OFF` by default, zero default-page cost, zero `@arcward/core` edits) that ties together discovered provinces, surveyed ring addresses, captured photo-survey postcards, notable landmarks, cairns, artifacts, and builder-glyph markings (`28-lore-and-discovery.md`). To respect the zero-moderation default (`22-multiplayer.md` MP2) and keep lore language-agnostic (`28-lore-and-discovery.md`), entries use strictly structured closed enums (7 entry kinds, 12 curated expedition field tags, and an 8-concept builders' script sighting tracker) with exact float64 `RingPos` coordinates, private per-`RingKey` OPFS/IndexedDB persistence, and an accessible WCAG 2.2 AA overlay dialog (`< 0.10 ms` idle cost).

## Consumes

- `@arcward/core` (read-only, no contract edits):
  - `RingKey`, `RingPos`, `RingSpec`, `deltaPosS`, `normalisePos`, `TILE_BASE_M`.
- `@arcward/obs`:
  - `obs.event` for low-frequency lifecycle transitions (`journal.entry.add`, `journal.entry.remove`, `journal.snapshot.rejected`).
- `@arcward/sim`:
  - `System`, `World` (`packages/sim/src/core/types.ts`), `ringKeyForSpec` (`packages/sim/src/atlas/state.ts`).
- `@arcward/ui` (PR 2/2):
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels`, adaptive scrim tokens (`--aw-bg-alpha`).
- `apps/web` (PR 2/2):
  - `App`, `FeatureFlag`, exact `@arcward/address` links, non-throwing debounced OPFS/IDB/memory persistence pattern from `apps/web/src/atlas-store/store.ts`.

## Produces

### PR 1/2 — Deterministic Field Journal Log, Closed Tag/Glyph Catalog, and Sim System (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/journal/**`:

- `FIELD_JOURNAL_FLAG = 'field-journal'`, `FIELD_JOURNAL_SNAPSHOT_VERSION = 1`, `MAX_JOURNAL_ENTRIES_PER_RING = 512`, `MAX_JOURNAL_TAGS_PER_ENTRY = 4`, `JOURNAL_GLYPH_DECODE_THRESHOLD = 3`, `JOURNAL_TELEPORT_SKIP_M = 500`.
- Closed catalogs (`catalog.ts`):
  - `JOURNAL_ENTRY_KINDS`: `'province' | 'survey' | 'postcard' | 'landmark' | 'cairn' | 'artifact' | 'marking'`, `isValidJournalEntryKind`.
  - `JOURNAL_FIELD_TAGS`: 12 closed expedition tags (`'vista'`, `'water-source'`, `'shelter'`, `'builder-ruin'`, `'glyph-sighting'`, `'rim-view'`, `'arch-crossing'`, `'high-ridge'`, `'cavern'`, `'flora-cluster'`, `'hazard'`, `'camp-site'`), `isValidJournalFieldTag`, `sanitizeJournalTags`.
  - `JOURNAL_BUILDER_GLYPHS`: 8 builders' script concepts (`'water'`, `'station'`, `'passage'`, `'plates'`, `'foundation'`, `'shelter'`, `'danger'`, `'star'`), `isValidJournalBuilderGlyph`, `glyphDecodeProgress(count)`.
- Deterministic log (`log.ts`):
  - `FieldJournalLog`: `recordEntry(req)`, `recordProvinceVisit(provinceId, pos, simTimeS, extra?)`, `togglePinned(id)`, `setEntryTags(id, tags)`, `removeEntry(id)`, `addTravelDistanceM(deltaM)`, `queryEntries(filter, spec?, origin?)`, `summary()`, `exportSnapshot()`, and atomic `importSnapshot(raw)` (rejects malformed/mismatched/non-finite/prototype-pollution inputs without mutating live state).
- Auto-discovered sim system & runtime APIs (`state.ts`, `system.ts`):
  - `system` (`name: 'field-journal'`, `order: 224`): O(1) zero-allocation no-op when `?flags=field-journal` is off; tracks ring-change isolation and accumulates seam-safe `deltaPosS` odometer distance while ignoring teleports (`> 500 m`).
  - Imperative APIs: `fieldJournalEnabled`, `getWorldFieldJournal`, `recordWorldJournalEntry`, `toggleWorldJournalPin`, `setWorldJournalTags`, `removeWorldJournalEntry`, `listWorldJournalEntries`, `getWorldJournalSummary`, `exportWorldJournalSnapshot`, `importWorldJournalSnapshot`, `stepFieldJournal`.

### PR 2/2 — Dormant Field Journal Overlay, Private OPFS Store, and `?flags=field-journal` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/field-journal/` (`types.ts`, `panel.ts`, `field-journal.test.ts`, `field-journal.browser.test.ts`) + additive `packages/ui/src/index.ts` exports:
  - Dormant (`el.hidden = true`, `0` DOM nodes, `0` rAF, `< 0.10 ms` idle cost) unless `?flags=field-journal` activates it via `FIELD_JOURNAL_EVENT` / `FIELD_JOURNAL_READY_EVENT`.
  - Accessible WCAG 2.2 AA (`>= 4.5:1`) `<dialog>` expedition logbook with entry-kind filter tabs, closed-tag stamp toggles, builders' script decoding progress meters, pin/unpin, exact `@arcward/address` jump/copy permalink, and zero free-text inputs.
- `apps/web/src/journal/` (`store.ts`, `store.test.ts`, `boot.ts`) & `apps/web/src/flags/field-journal.ts` (+ `.test.ts`, `.browser.test.ts`):
  - Private per-`RingKey` OPFS store (`arcward-field-journal/<hash>.json`) with IndexedDB/memory fallback, `5 s` debounce + `pagehide` flush.
  - Lazy dynamic import (`0` bytes loaded unless `?flags=field-journal` is active) and collision-free guarded hotkey `KeyJ`.

## Steps

1. **PR 1/2 — Unit & budget tests first (`packages/sim/src/journal/journal.test.ts`):**
   - Closed catalog & prototype-pollution rejection (`__proto__`, `constructor`, arbitrary text).
   - Deterministic `recordEntry`, `recordProvinceVisit` deduplication, `togglePinned`, `setEntryTags`, `removeEntry`, capacity eviction (unpinned oldest evicted first while preserving pinned entries), seam-safe `deltaPosS` proximity query across `s = 0`, builders' script decoding progression, atomic `importSnapshot` corruption rejection, and odometer teleport exclusion.
   - `measureBudget` (`@arcward/perfkit`) idle (`< 0.005 ms`) and 512-entry active (`< 0.05 ms`) CPU budget checks (`10x` CI guard per `AGENTS.md` rule 9; zero `performance.now()`).
2. **PR 1/2 — Implement `packages/sim/src/journal/**` and additive `packages/sim/src/index.ts`.**
3. **PR 2/2 — Implement dormant UI panel, OPFS/IDB store, lazy flag hook, tests, and live Cloudflare Preview verification.**

## Definition of done

- All Node and Chromium tests across `packages/sim/src/journal/**`, `packages/ui/src/panels/field-journal/**`, `apps/web/src/journal/**`, and `apps/web/src/flags/field-journal*.test.ts` pass, plus full `pnpm check`.
- Zero free-text inputs anywhere in sim records, snapshots, or UI; strictly private OPFS/IDB storage per `RingKey`.
- Idle sim cost `< 0.005 ms`, active 512-entry sim tick `< 0.05 ms`, idle UI cost `< 0.10 ms`, `0` bytes loaded when `?flags=field-journal` is absent, WCAG 2.2 AA contrast `>= 4.5:1`, verified on Cloudflare Preview URL.
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`, or `packages/ui/src/style.ts`.

## Out of scope

- Shared multiplayer journal syncing or free-text notes (deferred to M3 moderation / MP2).
- Authored cross-ring story prose fragments (pending LO1 in `docs/design/28-lore-and-discovery.md`).
