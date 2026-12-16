# Session Log: Modularize `packages/ui/src/panels/echo-stones/panel.ts` (#7071)

- **Issue:** `#7071` (`Refs #5374`)
- **Branch:** `antigravity/ui-echo-stones-panel-split-7071`

## What changed

Split the 1,492-LOC god file `packages/ui/src/panels/echo-stones/panel.ts` into cohesive, strictly acyclic `<= 600` LOC submodules under `packages/ui/src/panels/echo-stones/panel/`, preserving 100% of value/type exports, Clean View & HUD-yield CSS semantics, 3-pass layout-batched marker projection (`#1182`), accessible `<dialog>` focus restoration, `echo-stones.test.ts`, `echo-stones.browser.test.ts`, and `public.ts` API:

1. `packages/ui/src/panels/echo-stones/panel/styles.ts` (`459` LOC) — `ECHO_STONES_CSS` (Clean View selectors, `#3053`/`#3088` HUD-yield clearance, `progressiveDialogCss`, `prefers-reduced-motion`, and `forced-colors: active`, with zero `!important`).
2. `packages/ui/src/panels/echo-stones/panel/markers.ts` (`259` LOC) — `EchoMarkerSlot`, `EchoMarkerPose`, `createEchoMarkersLayer`, `hideEchoMarkers`, and `projectEchoMarkers` (preserving write/read/write 3-pass layout batching).
3. `packages/ui/src/panels/echo-stones/panel/proximity.ts` (`146` LOC) — `EchoProximityCard` and `createEchoProximityCard` building and updating the proximity & synchronized Tier 1 transcript card.
4. `packages/ui/src/panels/echo-stones/panel/composer.ts` (`407` LOC) — `deepActiveElement` and `createEchoComposerDialog` managing the `<dialog>` Echo-Stone composer (`KeyN`), closed timbre/cadence/phrase controls, status banner, and Escape focus restore.
5. `packages/ui/src/panels/echo-stones/panel.ts` (`375` LOC; was `1,492` LOC) — Barrel re-exporting `ECHO_STONES_CSS` and default-exporting `panel` orchestrating state, rAF loop, snapshot updates, and lifecycle teardown.
6. `packages/ui/src/panels/echo-stones/panel-barrel.test.ts` (`69` LOC) — Regression tests locking runtime export parity (`ECHO_STONES_CSS` and `default`), `<= 600` LOC ceiling per module, acyclic module import DAG, and zero `performance.now()`.
7. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"packages/ui/src/panels/echo-stones/panel.ts": 1492` (`-1,492` cap LOC).

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` on `971a7905b`:
  - `repo checks`: `24/24` passed in `4.0 s` (including `hud-z-ladder`, `no-aw-ui-hidden`, `ui-hygiene`, `dead-code`, `max-loc`, and `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `10/10` tasks passed in `29.4 s` (`@arcward/ui:test:node` `75` files / `377` tests incl. `src/panels/echo-stones/echo-stones.test.ts` and `src/panels/echo-stones/panel-barrel.test.ts`; `@arcward/web:test:node` `498` files / `2,977` tests incl. `src/flags/echo-stones.test.ts`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on 971a7905b in 34 s`.
- Updated this log and re-verified `env -u CI pnpm check --strict --browser=none` on the final Draft PR commit.
