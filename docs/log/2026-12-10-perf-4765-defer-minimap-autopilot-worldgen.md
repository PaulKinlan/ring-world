# 2026-12-10 — Defer Minimap, Autopilot, Field Journal, Chord Drive & Ring Thermals Off Bare `/` (`Refs #4765` Slice #2b)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Refs #4765` (Slice #2b: defer dormant/hotkey/flight-gated default-on flags off bare `/` main-thread startup)
- **Branch:** `antigravity/perf-4765-defer-minimap-autopilot-worldgen`

## Summary of Changes

1. **`apps/web/src/flags/ring-minimap.ts` + `apps/web/src/ring-minimap/stub.ts`:**
   - Explicit `?flags=ring-minimap` continues attaching `ring-minimap/boot.ts` eagerly.
   - Bare `/` loads only `ring-minimap/stub.ts` (`4,068 B` raw / `1,772 B` gz) rendering the resting `.aw-rm-root > .aw-rm-trigger` pill (`z-index: 15`, full responsive, Clean View `.aw-clean`, and `forced-colors` CSS) and capture-phase `Alt+Shift+5` listener, upgrading cleanly to `ring-minimap/boot.ts` (`startOpen: true`) on first click or hotkey.

2. **`apps/web/src/flags/flight-autopilot.ts` + `apps/web/src/flight-autopilot/stub.ts`:**
   - Explicit `?flags=flight-autopilot` continues attaching `flight-autopilot/boot.ts` eagerly.
   - Bare `/` loads only `flight-autopilot/stub.ts` (`3,982 B` raw / `1,798 B` gz) rendering the resting `.aw-fa-host > .aw-fa-pill` launcher (`z-index: 15`, Clean View & `forced-colors` CSS, `Alt+Shift+=` guard), upgrading to `flight-autopilot/boot.ts` + `setOpen(true)` on first click or hotkey (preserving `bare-launchers.ts` & `tool-dock` `.aw-fa-pill` click triggers).

3. **`apps/web/src/flags/field-journal.ts` + `apps/web/src/journal/stub.ts`:**
   - Explicit `?flags=field-journal` continues attaching `journal/boot.ts` eagerly.
   - Bare `/` loads only `journal/stub.ts` (`2,314 B` raw / `1,156 B` gz) keeping the `@arcward/ui` `"Journal"` pill active (`FIELD_JOURNAL_EVENT { active: true }` + `FIELD_JOURNAL_READY_EVENT` replay) while deferring `journal/boot.ts` (`@arcward/{worldgen,sim,address,ui}`) until `KeyJ`, `.aw-journal-open-btn` click, `FIELD_JOURNAL_ACTION_EVENT`, `'survey'`/`'discovery'`, or `>= 25 m` travel.

4. **`apps/web/src/flags/chord-drive.ts` + `apps/web/src/chord-drive/stub.ts`:**
   - Explicit `?flags=chord-drive` continues attaching `chord-drive/boot.ts` eagerly.
   - Bare `/` loads only `chord-drive/stub.ts` (`1,296 B` raw / `756 B` gz) subscribing via `../craft/bridge.ts` and `CHORD_DRIVE_ACTION_EVENT`, deferring `chord-drive/boot.ts` until `tier === 'ship'` or an explicit action fires.

5. **`apps/web/src/flags/ring-thermals.ts` + `apps/web/src/thermals/stub.ts`:**
   - Explicit `?flags=ring-thermals` continues attaching `thermals/boot.ts` eagerly.
   - Bare `/` loads only `thermals/stub.ts` (`1,469 B` raw / `845 B` gz), deferring `thermals/boot.ts` until `KeyL`, `mode === 'fly'`, sky spawn (`h >= 25 m`), or climbing `>= 3 m` aloft.

6. **Tests:**
   - Updated `apps/web/src/flags/{chord-drive,field-journal,ring-thermals}.test.ts` and added `apps/web/src/flags/{ring-minimap,flight-autopilot}.test.ts` proving deferred bare-`/` behavior, activation triggers, early `stop()` cancellation, explicit `?flags=<name>` eager behavior, and `await vi.dynamicImportSettled()` cleanup.

## Measured Bundle Impact (`pnpm --filter @arcward/web build`)

- **HTML static `<modulepreload>` graph (10 chunks):** `427,999 B` raw / `139,094 B` gz (within `450 kB` raw / `140 kB` gz budget).
- **Deferred heavy `boot.ts` closures on bare `/` (`0 B` loaded at idle startup):**
  - `ring-minimap/boot.ts` (`39,405 B` self / `12,355 B` gz): `1,071,641 B` raw / `369,729 B` gz (4 chunks)
  - `flight-autopilot/boot.ts` (`59,821 B` self / `17,604 B` gz): `1,729,952 B` raw / `589,765 B` gz (5 chunks)
  - `journal/boot.ts` (`14,410 B` self / `5,417 B` gz): `2,576,121 B` raw / `804,641 B` gz (8 chunks)
  - `chord-drive/boot.ts` (`13,249 B` self / `4,915 B` gz): `2,580,591 B` raw / `806,476 B` gz (9 chunks)
  - `thermals/boot.ts` (`6,555 B` self / `2,755 B` gz): `2,568,574 B` raw / `802,238 B` gz (9 chunks)
  - **Union deferred (14 non-HTML chunks):** `2,701,090 B` raw / `844,866 B` gz
  - **Lightweight stubs (5 non-HTML chunks):** `13,129 B` raw / `6,327 B` gz (`-2,687,961 B` / `-99.5%` raw, `-838,539 B` / `-99.3%` gz net across these 5 subsystems on idle bare `/`)

## Verification

- `pnpm exec biome check --write` on all 15 touched/added files: clean (`38ms`).
- `pnpm --filter @arcward/web typecheck` & targeted `--repeats 10` (`7/7` files, `17/17` tests x10, incl. `bundle-diet.test.ts` & `clean-view-coverage.test.ts`): passed.
- Off-GPU `pnpm check --browser=none` (`abc7a4a37`, merged `ab51df7e8`): `19/19` repo checks + `@arcward/web` `typecheck`, `lint` (`984` files), `build`, `test:node` (`275/275` files / `1,554/1554` tests) passed in `82 s`.
- Uncached full `[chromium-slot]` `pnpm check` (`87af93ead`, merged `ded72393c`): `19/19` repo checks (`19.4 s`), `@arcward/web:test:node` (`275/275` files / `1,557/1,557` tests), `@arcward/web:test:browser` (`chromium-isolated` `96/96` files / `257/257` tests in `130.03 s` + `vitest.copy.config.ts` `22/23` files / `72/74` tests with pre-existing `skeleton-shared.browser.test.ts` skip in `16.79 s`) — `pnpm check passed on 87af93ead in 192 s`.
- Merged `origin/main` `9673b46ee` (`PR #4773` `@arcward/ui` lazy panels) and confirmed all 5 `stub-*.js` chunks remain `inHtml=false` (`15,656 B` raw / `7,500 B` gz combined; `bundle-diet.test.ts` `3/3` pass); final SHA `pnpm check` posted on PR.
