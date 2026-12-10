# 2026-12-10 — Field Guide & Ring Encyclopedia v3: 24+ Generators, Option B 3L+3W Mirrors, Live M3–M6 Discoveries & Hygiene Parity

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-field-guide-v3`
**Owned files:** `apps/web/src/field-guide/**`, `docs/log/2026-12-10-feat-field-guide-v3.md`

## What changed

1. **Full `>= 24` Live World Generator Encyclopedia & Option B `3L+3W` Architecture (`entries.ts`, `boot.ts`):**
   - Expanded `FIELD_GUIDE_BIOME_PROFILES` from `18 -> 24` curated profiles adding `badlands-hoodoos-v1`, `glacial-lagoons-v1`, `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, and `obsidian-steppes-v1` (1:1 parity with all 24 live `listWorldGenerators()` plus graceful fallback for unknown future slugs).
   - Upgraded `resolveFieldGuideStrip` and `evaluateFieldGuideContext` so even `bands: 6`, odd `bands: 3`, AND omitted `bands` on `generator: 'oneill-banded-v1'` all normalize cleanly to `3` pairs (`3L+3W`, `45° solar mirrors`), and added a `Solar Mirrors` (`3L+3W · 45° mirror banks`) metric card inside the `Habitat` tab.
2. **Passive M3/M4/M5/M6 Live Field-Discovery Highlights (`live-discoveries.ts`, `boot.ts`, `entries.ts`):**
   - Added pure zero-DOM parsers (`parseFieldGuideLiveDiscovery`) & ordered reducer (`applyFieldGuideDiscoveryUpdate`) aligned 1:1 with live schemas across all 7 events:
     - `arcward:fauna-call` (`FaunaCallResult` `kind`/`affectedCount`/`direction` + `speciesId`/`callKind`), `arcward:ecology` (`EcologyHudSnapshot` `seasonQuarter` + `seasonPhaseDeg` fallback + `seasonKind` + `migrationIntensity`/`migrationHeadingLabel`), `arcward:transit-relay-repaired` (ignoring `'damaged'`), `arcward:building-enclosure` (`BuildingEnclosureDetail` `active`/`sheltered`/`enclosure`/`hearthWarmth`/`material`), `arcward:dig-salvage-yield` (`stratum`/`builderAlloy`/`calcite`/`basalt`/`soil`/`excavatedVolumeM3`), `arcward:craft-flight-envelope` (all 5 `#3410` regimes with `'surface-aero'` clear), and `arcward:system-space-render` (set + clear).
   - Wired `{ passive: true }` `WeakSet<Event>`-deduplicated `doc` + `win` listeners rendering live observation cards strictly inside the existing `Here` tab (`[data-fg-live-discoveries="true"]`, hidden when empty — zero new floating pills), included them in `buildFieldGuideNoteText`, cleared on `onRingChange`, and detached all 14 listeners in idempotent `stop()`.
3. **Clean View, Isolated Escape (`NO_ACTIVE_DOC`) & Forced-Colors Hygiene (`entries.ts`, `boot.ts`):**
   - Added `isFieldGuideCleanViewActive` (`html.aw-clean` + `body.aw-clean` + `.aw-ui.aw-clean`) and `body.aw-clean .aw-fg-host` CSS rule.
   - Isolated `isEditableKeyTarget(..., NO_ACTIVE_DOC)` checks in `shouldToggleFieldGuide` and `shouldCloseFieldGuideOnEscape` so stub documents never leak `globalThis.document.activeElement` while keeping searchbox focus & IME `keyCode === 229` guards intact.
   - Upgraded `@media (forced-colors: active)` with `:hover:not(:disabled)` (`border-color: Highlight`), `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), `[aria-selected="true"]:hover:not(:disabled)` / `[aria-selected="true"]:focus-visible` (`Highlight`/`HighlightText`), and `color: inherit` inner labels with zero `!important`.

## Verification

- `pnpm exec biome check apps/web/src/field-guide/` — 0 errors / 0 warnings.
- `node tools/check/src/cli.ts` — 17/17 repo checks PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/field-guide/field-guide.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `1440×900` `src/field-guide/field-guide.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
