# 2026-12-10 — Defer Live Presence, Shared Edits, Shared World Sync, Field Guide, Controls Guide & Photo Mode Off Bare `/` (`Refs #4765` Slice #2c)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Refs #4765` (Slice #2c: remaining default-on bare-`/` feature deferrals, idle timer elimination, and `@arcward/light` dynamic import narrowing)
- **Branch:** `antigravity/perf-4765-defer-slice-2c` (off `origin/main` `420abfdb1`)

## Summary of Changes

1. **Lazy `/r/` gating for Phase-1/2/3 Shared Worlds (`live-presence`, `shared-edits`, `shared-world-sync`) + shared `apps/web/src/shared-world/pathname.ts`:**
   - **`apps/web/src/flags/live-presence.ts` + `apps/web/src/live-presence/stub.ts` + `live-presence/boot.ts` (`startVisible?`):** Explicit `?flags=live-presence` attaches eagerly; `/w/<ring>` upgrades cleanly; bare `/` (`/r/`) keeps 0 hidden pill DOM and 0 worker/client imports until `Alt+Shift+P` (`startVisible: true`) or `/w/<ring>` navigation.
   - **`apps/web/src/flags/shared-edits.ts` + `apps/web/src/shared-edits/stub.ts` + `shared-edits/boot.ts` (`startOpen?`):** Explicit `?flags=shared-edits` attaches eagerly; bare `/` (`/r/`) mounts only the resting `.aw-se-root > .aw-se-pill` (`Edits · Local (Alt+Shift+X)`, `z-index: 15`, Clean View & `forced-colors` CSS) until clicked (`startOpen: true`), `Alt+Shift+X` pressed (`startOpen: true`), `arcward:shared-edits-op` fires (buffered & replayed via `submitEdit`), or `/w/<ring>` opens.
   - **`apps/web/src/flags/shared-world-sync.ts` + `apps/web/src/shared-world/stub.ts`:** Explicit `?flags=shared-world-sync` attaches eagerly; bare `/` (`/r/`) dispatches the initial offline `arcward:shared-world-sync` status without loading `shared-world/boot.ts`, `client.ts`, or referencing the `141.5 kB` `net-*.js` worker until entering `/w/<ring>`.

2. **Idle-dormant UI/hotkey/discovery deferrals (`field-guide`, `controls-guide`, `photo-mode`):**
   - **`apps/web/src/flags/field-guide.ts` + `apps/web/src/field-guide/stub.ts` + `field-guide/boot.ts` (`startOpen?`):** Mounts resting `.aw-fg-host > .aw-fg-pill` (`Field Guide · X/7 (Alt+Shift+3)`, reading persisted count safely from `localStorage`) with Clean View & `forced-colors` CSS, eliminating both `boot.ts` (`54.2 kB`) and the continuous `500 ms` idle `setInterval` on bare `/` until click, `Alt+Shift+3`, `arcward:weather` / discovery events (buffered & replayed), O'Neill caps, `fly`, or `>= 25 m` / `>= 15 m` vertical move.
   - **`apps/web/src/flags/controls-guide.ts` + `apps/web/src/controls-guide/stub.ts`:** Mounts resting `button.aw-cg-trigger` (`?`, `data-panel="controls-guide"`, responsive + Clean View + `forced-colors` CSS) until clicked or `?` / `Shift+/` pressed, cleanly swapping stub DOM before `attachControlsGuide(app).open()`.
   - **`apps/web/src/flags/photo-mode.ts` + `apps/web/src/photo-mode/stub.ts`:** Mounts 0 DOM at rest and defers `photo-mode/boot.ts` (`38.0 kB`) until `Shift+P`, activating immediately (`setActive(true)`).

3. **Narrowed dynamic `import('@arcward/light')` call sites (`ui-adaptive-scrim`, `stings-boot`, `soundscape-boot`):**
   - Destructured `{ createLightSample, lightAtInto }` directly inside `apps/web/src/flags/ui-adaptive-scrim.ts`, `apps/web/src/audio/stings-boot.ts`, and `apps/web/src/audio/soundscape-boot.ts` (leaving `audio-director/boot.ts` untouched for `#4781`).

4. **Tests:**
   - Added `apps/web/src/flags/defer-slice-2c.test.ts` covering deferred bare-`/` behavior, Clean View / modal / editable guards, activation triggers & replay, idle `setInterval` avoidance on `field-guide`, explicit `?flags=<name>` eager loading, and `ui-adaptive-scrim` narrowed light loading.

## Measured Bundle Impact (`pnpm --filter @arcward/web build`, stacked on `origin/main` `420abfdb1`)

- **Deferred main-thread `boot.ts` closures on bare `/` (`0 B` loaded at idle startup):**
  - `live-presence/boot.ts`: `68,305 B` raw / `21,676 B` gz (vs `live-presence/stub.ts`: `1,912 B` raw / `1,098 B` gz, `inHtml=false`)
  - `shared-edits/boot.ts`: `52,321 B` raw / `16,041 B` gz (vs `shared-edits/stub.ts`: `6,234 B` raw / `2,384 B` gz, `inHtml=false`)
  - `shared-world/boot.ts`: `22,815 B` raw / `7,968 B` gz (vs `shared-world/stub.ts`: `2,135 B` raw / `1,234 B` gz, `inHtml=false`)
  - `field-guide/boot.ts`: `54,244 B` raw / `17,633 B` gz + `500 ms` `setInterval` (vs `field-guide/stub.ts`: `5,505 B` raw / `2,549 B` gz, `inHtml=false`)
  - `controls-guide/boot.ts`: `33,428 B` raw / `9,712 B` gz (vs `controls-guide/stub.ts`: `4,527 B` raw / `1,787 B` gz, `inHtml=false`)
  - `photo-mode/boot.ts`: `38,000 B` raw / `13,686 B` gz (vs `photo-mode/stub.ts`: `1,679 B` raw / `899 B` gz, `inHtml=false`)
  - **Union deferred across all 6 main-thread closures (9 chunks):** `264,104 B` raw / `84,263 B` gz -> replaced at rest by **7 lazy `stub.ts` chunks (`21,272 B` raw / `9,499 B` gz, `-242,832 B` / `-91.9%` raw, `-74,764 B` / `-88.7%` gz)**, plus keeping `net-*.js` (`141,540 B` raw / `41,569 B` gz) unreachable from bare `/`.
- **HTML `<modulepreload>` graph (`42` chunks):** `413,372 B` raw / `143,845 B` gz (`< 450 kB` raw budget).

## Verification

- Targeted `--repeats 10` (`7/7` files, `22/22` tests x10 in `1.34 s`, incl. `defer-slice-2c.test.ts`, `clean-view-coverage.test.ts`, `bundle-diet.test.ts`, `core-graduation-w{2,4,5,6}.test.ts`) + feature unit suites (`9/9` files, `79/79` tests in `1.27 s`): passed.
- Off-GPU `pnpm check --browser=none` and full `[chromium-slot]` `pnpm check`: recorded on PR.
