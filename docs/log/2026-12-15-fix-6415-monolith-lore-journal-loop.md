# 2026-12-15 — Connect Ancient Echo-Stone monoliths to First Light & lore whispers and lazy-open Field Journal from Builder clues (`Closes #6415`, `#5375`)

- **Branch:** `antigravity/fix-6415-monolith-lore-journal-loop` (base: `origin/main` `6550c9735`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `apps/web/src/first-light/{targets,first-light.test}.ts`, `apps/web/src/lore-decoder/{boot,expedition-bridge,journey-bridge,site-scan,boot.test,journey-clue.test}.ts`, `docs/log/2026-12-15-fix-6415-monolith-lore-journal-loop.md`
- **Out of scope:** `apps/web/src/skeleton/**` (untouched; conflict-free with `PR #6411`)

## Audit Findings (`origin/main@6550c9735`, 20 deterministic seeds)

- **Ancient Echo-Stones** spawn within walking sightline (`<= 300 m`) on `15/20` (`75%`, median `173 m`) of bare `/` (`small`) rings and `14/20` (`70%`, median `172 m`) of `/r/<random>` rings, whereas sculpted `heroLandmarks` sit at median `1,333 m` on `/` (`1/20 <= 300 m`) and `991 m` on `/r/<random>` (`0/20 <= 300 m`), and 3D `modelSites` ruins/stations appear within `~1.6 km` on `0/20` `/` and `1/20` `/r/<random>` rings.
- `pickFirstLightTarget` ignored `seedAncientEchoStones`, leaving `4/20` `/` (`5/20` `/r/`) spawns with `target: null` and `3/20` more picking `> 550 m` distant landmarks.
- `lore-decoder/site-scan.ts` ignored `ancient:...` Echo-Stones so walking up to the nearest 3D monolith emitted neither a carved inscription whisper nor a connected `journeyClue`.
- `lore-decoder/journey-bridge.ts` dispatched non-cancelable `arcward:open-field-journal` on `"Open journal"`, while `field-journal` is opt-in (Wave 3) and absent from `BARE_LAUNCHER_IDS`, turning `"Open journal"` on the default Builder clue card into a silent no-op on `/` and `/r/<random>`.

## Changes

1. **Lazy Field Journal on `"Open journal"` (`apps/web/src/lore-decoder/{journey-bridge,expedition-bridge}.ts`):**
   - Buffers emitted `FIELD_JOURNAL_ACTION_EVENT` details (`<= 16`) until Field Journal is present.
   - Dispatches cancelable `arcward:open-field-journal`; if unhandled (`!ev.defaultPrevented && result !== false`), lazily `import('../journal/boot.ts')`, mounts `attachFieldJournal(app, { showTrigger: false, doc, win })`, replays buffered clue actions, and re-dispatches `arcward:open-field-journal` so the journal opens pre-populated (`0` tick-0 bytes, `0` new HUD triggers).
   - Tears down any lazy `FieldJournalController` inside `journeyBridge.stop()`.
2. **First Light Echo-Stone walking-reach fallback (`apps/web/src/first-light/targets.ts`):**
   - Added `'echo-stone'` to `FirstLightTargetSource`.
   - When `pickFirstLightTarget` finds no candidate within `FIRST_LIGHT_WALK_REACH_M` (`550 m`) (`best === null || best.distanceM > FIRST_LIGHT_WALK_REACH_M`), evaluates `seedAncientEchoStones(ctx, pos)` (`kind: 'monolith'`, `source: 'echo-stone'`), preserving `amber-hollow` Hero Portal (`~260 m`) and walking-reach terrain features (`<= 450 m`).
3. **Ancient Echo-Stone carved inscriptions (`apps/web/src/lore-decoder/{site-scan,boot}.ts`):**
   - Exported `mergeAncientEchoStoneInscriptions` and wired it into both `finalizeInscriptions` and incremental `onEchoStones` (`ECHO_STONES_EVENT` listeners) for `ancient:` Echo-Stones within `FEATURE_QUERY_RADIUS_M` (`2,000 m`), preserving the `>= 8 m` movement whisper gate (`LORE_WHISPER_MIN_DISPLACEMENT_M`) and `45 m` approach range.

## Verification

- `pnpm exec biome check --write apps/web/src/first-light/ apps/web/src/lore-decoder/`: passed (`21` files).
- `pnpm --filter @arcward/web exec vitest run --project node src/first-light/first-light.test.ts src/lore-decoder/boot.test.ts src/lore-decoder/journey-clue.test.ts src/lore-decoder/expedition.test.ts src/lore-decoder/render-bridge.test.ts`: passed (`5/5` files, `39/39` tests).
- `pnpm --filter @arcward/web exec vitest run --project node dev/worklet-dist.test.ts vite.config.test.ts`: passed (`2/2` files, `8/8` tests; `worklets=34 jsAssets=810 preloads=7 bootClosure=72`, `+0` JS assets / `0 B` bare `/` `boot-shell` preload impact).
- Stage 1 off-GPU strict check (`pnpm check --strict --browser=none`) tracked on `PR #6416`.
