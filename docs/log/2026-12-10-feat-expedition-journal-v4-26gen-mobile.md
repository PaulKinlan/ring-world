# 2026-12-10 — Expedition Journal v4: 26/26 Live Generator Parity, Prototype-Safe Labels, Option A/B Fix, Dialog Clean View & Mobile Clamp

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-expedition-journal-v4-26gen-mobile`
- **Scope (`apps/web/src/expedition-journal/**` + fresh log):**
  - `apps/web/src/expedition-journal/model.ts`:
    - Completed `JOURNAL_GENERATOR_LABELS` from `20 -> 26/26` live registered generators (adding `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `bioluminescent-fjords-v1`, and `redwood-calderas-v1`).
    - Exported prototype-safe `hasCuratedJournalGenerator(id)` (`Object.hasOwn`, case-insensitive trim) and fixed prototype-key lookup bug in `formatJournalGeneratorName` (`toString`/`constructor`/`__proto__` no longer resolve to `Object.prototype` properties; deterministic `27+` title-case fallback).
    - Fixed `resolveJournalBandPairs`: explicit finite `bands < 2` (Option A `bands: 1`) now returns `0` even on `oneill-banded-v1`, while omitted/non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` (case-insensitive) cleanly defaults to `3` pairs (`3L+3W`).
  - `apps/web/src/expedition-journal/boot.ts`:
    - Extended 4-selector Clean View CSS to also hide open `dialog.aw-ej-dialog` (zero `!important`).
    - Added `.aw-live-presence` & `.aw-mcpc-trigger` to top-center dialog `max-height` yield rules.
    - Hardened `@media (max-width: 640px)` mobile clamp (`max-width: calc(100vw - 20px)` on `.aw-ej-host`, `min-height: 32px` on `.aw-ej-trigger`, `width: calc(100vw - 24px); padding: 12px` on `dialog.aw-ej-dialog`).
  - `apps/web/src/expedition-journal/expedition-journal.test.ts` & `expedition-journal.browser.test.ts`:
    - Added Node tests pinning `26/26` live generators from `listWorldGenerators()`, prototype safety, `27+` fallback, Option A `bands: 1` vs defaulted Option B `3L+3W`, and dialog Clean View/mobile CSS.
    - Added Chromium assertions verifying `0 px` overlap vs wide `340px` Share + `? Help` + `⚙ Options` + Compass at `1440×900`, `390×844` mobile on-screen clamp (`>= 32px` tap height, zero horizontal overflow), and Clean View hiding both `.aw-ej-host` and open `dialog.aw-ej-dialog`.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/expedition-journal`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/expedition-journal/expedition-journal.test.ts` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/expedition-journal/expedition-journal.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
