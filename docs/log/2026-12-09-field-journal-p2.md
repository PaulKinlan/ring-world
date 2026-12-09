# 2026-12-09: Expedition Field Journal Overlay, OPFS Store, and `?flags=field-journal` (`#1109` PR 2/2)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`)
- **Task:** `docs/tasks/field-journal.md` (Wave 14, issue `#1109`, PR 2/2 `Closes #1109`)
- **Branch:** `antigravity/feat-1109-field-journal-p2`

## What changed

1. **Dormant Expedition Field Journal UI panel (`packages/ui/src/panels/field-journal/{types,panel,field-journal.test,field-journal.browser.test}.ts` + additive `packages/ui/src/index.ts` exports):**
   - Strictly dormant on mount (`id: 'field-journal'`, `area: 'bottom-left'`, `order: 68`, `el.hidden = true`, `0` DOM nodes, `0` rAF, zero per-frame `render()` work) until `?flags=field-journal` activates it via `FIELD_JOURNAL_EVENT` / synchronous `FIELD_JOURNAL_READY_EVENT` handshake.
   - Accessible WCAG 2.2 AA (`>= 4.5:1` contrast on dark frosted scrim, keyboard focus restore, `aria-pressed` / `aria-live`) `<dialog>` expedition logbook with summary metrics (entries, provinces, distance traveled, decoded glyphs), closed-enum observation logger (kind chips, up to 4 curated expedition tags, optional builders'-script glyph sighting, pin toggle), 8 builders'-script decoding progress bars, kind/pin filters, and per-entry Pin/Jump/Copy Link/Remove actions.
   - Strictly zero free-text inputs (`0` `<input type="text">` / `<textarea>`), respecting `22-multiplayer.md` MP2 and `28-lore-and-discovery.md`.
   - Plain-data UI contract kept decoupled from `@arcward/sim` per package layer rules (`@arcward/ui` Layer 5).

2. **Private per-ring OPFS/IDB/memory store (`apps/web/src/journal/{store,store.test}.ts`):**
   - Stores ring-isolated JSON snapshots under `arcward-field-journal/<fnv1a-hash>.json` in OPFS with automatic IndexedDB (`arcward-field-journal-v1`) and in-memory fallback, `5 s` debounced writes + `pagehide` flush, corrupt-JSON rejection, and non-throwing degradation when storage is unavailable.

3. **Runtime bridge & lazy feature flag (`apps/web/src/journal/boot.ts`, `apps/web/src/flags/field-journal{,.test,.browser.test}.ts`):**
   - Strictly lazy dynamic `import('../journal/boot.ts')` inside `apply(app)` -> **0 bytes loaded** on the default page when `?flags=field-journal` is absent.
   - Bridges `@arcward/sim` `FieldJournalLog` with `app.sim` (`view` seam-safe `deltaPosS` odometer with `> 500 m` teleport exclusion + province discovery via `provinceBlendAt`, `survey` auto-capture, `discovery` landmark auto-capture), `app.onRingChange` ring isolation, guarded `KeyJ` shortcut (`defaultPrevented`, `repeat`, modifiers, editable targets, `dialog[open]`, `.aw-clean`), exact `@arcward/address` permalinks, and Jump (`teleport` + `debugHop: 'ground'`).

## Measurements & Verification

- **Idle UI update budget (`@arcward/perfkit` `measureBudget`, Chromium headless, `0` raw `performance.now()`):**
  - `mount.browser.test.ts`: `ui panel field-journal: raw=0.0001 ms, norm=0.0001 ms/frame (runner 1.00x)` (22/22 PASS).
  - `field-journal.browser.test.ts`: `idleUpdate = 0.00423 ms` (`runnerFactor = 1.00`, real budget `< 0.100 ms` — `23×` headroom).
- **WCAG 2.2 AA contrast & accessibility (`field-journal.browser.test.ts`):**
  - Open pill button, dialog title/subtitle, summary stats, chips, primary action button, and card text verified `>= 4.5:1` contrast; `0` free-text inputs verified in DOM.
- **Test suites:**
  - `pnpm exec biome check`: `12/12` files, `0` errors, `0` warnings.
  - `@arcward/ui typecheck` & `@arcward/web typecheck`: PASS.
  - `@arcward/ui` Node suite: `24/24` files (`109/109` tests) PASS.
  - `@arcward/web` Node `journal/store.test.ts` + `flags/field-journal.test.ts`: `2/2` files (`4/4` tests) PASS.
  - `@arcward/ui` Chromium `mount.browser.test.ts` + `layout-overlap.browser.test.ts` + `field-journal.browser.test.ts`: `3/3` files (`28/28` tests) PASS.
  - `@arcward/web` Chromium `flags/field-journal.browser.test.ts`: `1/1` PASS (`84 ms`).
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
  - `pnpm --filter @arcward/web build`: `493` modules built cleanly (`613 ms`), with `journal/boot.ts` split into its own lazy chunk.
