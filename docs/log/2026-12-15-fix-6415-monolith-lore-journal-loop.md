# 2026-12-15 — Connect Ancient Echo-Stone monoliths to First Light & lore whispers and lazy-open Field Journal from Builder clues (`Closes #6415`, `#5375`)

- **Branch:** `antigravity/fix-6415-monolith-lore-journal-loop` (base: `origin/main` `6550c9735`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `apps/web/src/lore-decoder/**`, `apps/web/src/first-light/**`, `docs/log/2026-12-15-fix-6415-monolith-lore-journal-loop.md`
- **Out of scope:** `apps/web/src/skeleton/**` (kept untouched for `PR #6411`)

## Plan

1. **Lazy Field Journal on `"Open journal"` (`apps/web/src/lore-decoder/{boot,journey-bridge}.ts`):**
   - Dispatch `arcward:open-field-journal` with `cancelable: true`.
   - When unhandled on default bare `/` or `/r/<random>`, lazy-`import('../journal/boot.ts')` on click, mount `attachFieldJournal(app, { showTrigger: false })`, replay the recorded clue action (`FIELD_JOURNAL_ACTION_EVENT`), and open the journal dialog (zero tick-0 preload bytes, zero new HUD buttons, clean `stop()` teardown).
2. **First Light Ancient Echo-Stone fallback (`apps/web/src/first-light/targets.ts`, `sequence.ts`):**
   - Include `seedAncientEchoStones` (`source: 'echo-stone'`, `kind: 'monolith'`) in `pickFirstLightTarget` when no target is already found within `FIRST_LIGHT_WALK_REACH_M` (`550 m`), preserving `amber-hollow` Hero Portal (`~260 m`) and walking-reach terrain features.
3. **Ancient Echo-Stone carved inscriptions (`apps/web/src/lore-decoder/{site-scan,boot}.ts`):**
   - Synthesize carved `SiteInscription` items for nearby `ancient:...` Echo-Stones (both on initial scan when cached/seeded and live when `ECHO_STONES_EVENT` arrives) so walking within `LORE_WHISPER_RANGE_M` (`45 m`) after `>= 8 m` movement triggers the quiet whisper, Builder clue card, journal action, and compass next-site pip.
4. **Tests & Measurements:**
   - Add unit tests in `first-light.test.ts` and `journey-clue.test.ts` / `boot.test.ts`.
   - Verify `0 B` bare `/` `boot-shell` preload delta and Stage 1 `pnpm check --strict --browser=none`.
