# Session Log: Modularize `packages/ui/src/panels/cairns/panel.ts` (#7103)

- **Issue:** `#7103` (`Refs #5374`)
- **Branch:** `antigravity/ui-cairns-panel-split-7103`
- **PR:** `#7104`

## What changed

Split the 1,418-LOC god file `packages/ui/src/panels/cairns/panel.ts` into cohesive, strictly acyclic `<= 600` LOC submodules under `packages/ui/src/panels/cairns/panel/`, following the `echo-stones/panel.ts` (`#7072`) and `artifacts/panel.ts` (`#7079`) splits. It preserves 100% of runtime exports (`CAIRNS_CSS`, `default`), byte-identical CSS (Clean View, HUD-yield clearance, progressive dialog motion, reduced-motion, forced-colors), dormancy (zero DOM / zero rAF until `SIGNAL_CAIRNS_EVENT`), the `SIGNAL_CAIRNS_READY_EVENT` replay, the 3-pass layout-batched marker projection (`#1182`), `<dialog>` open / close / focus restore / Escape / `cancel` handling, status nonce dedupe, teardown, `cairns.test.ts`, `cairns.browser.test.ts`, `dialog-motion.test.ts`, and the `public.ts` API:

1. `packages/ui/src/panels/cairns/panel/styles.ts` (`420` LOC) — `CAIRNS_CSS`, extracted with `sed -n '51,466p'` from the original. `diff <(git show origin/main:packages/ui/src/panels/cairns/panel.ts | sed -n '51,466p') <(sed -n '5,420p' packages/ui/src/panels/cairns/panel/styles.ts)` is empty.
2. `packages/ui/src/panels/cairns/panel/markers.ts` (`263` LOC) — `CairnMarkerSlot`, the module-private triangle / arrow SVG builders, `createCairnMarkersLayer`, `hideAllCairnMarkers`, and `projectCairnMarkers` (write / read / write passes unchanged).
3. `packages/ui/src/panels/cairns/panel/cards.ts` (`134` LOC) — `createCairnTriggerBar` (`Place Cairn` button with `aria-keyshortcuts="B"`, count badge, hidden `?cairn=` arrival strip) and `createCairnInspectorCard` (Track as Waypoint, Copy Permalink, Remove, Close).
4. `packages/ui/src/panels/cairns/panel/composer.ts` (`359` LOC) — `createCairnComposerDialog` (kind toggle, closed Tier 1 phrase wheel, live preview, nonce-deduped status with `info` close + toast, `showModal` with `aria-modal` only for a real top-layer modal (`#5137`), focus restore, Escape / `cancel` / `close` handling).
5. `packages/ui/src/panels/cairns/panel.ts` (`424` LOC; was `1,418`) — Barrel re-exporting `CAIRNS_CSS` and default-exporting `panel`, which holds state and orchestrates the view reader, rAF loop, event detail application, and teardown.
6. `packages/ui/src/panels/cairns/panel-barrel.test.ts` (`69` LOC) — Locks runtime export parity (`CAIRNS_CSS`, `default`), the `<= 600` LOC ceiling per module, an acyclic import DAG, and zero `performance.now()`.
7. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"packages/ui/src/panels/cairns/panel.ts": 1418` (`-1,418` cap LOC).

Import DAG: `panel.ts` → `panel/{styles,markers,cards,composer}.ts` → `../types.ts` and shared `dom.ts` / `format.ts` / `waypoints/project.ts` / `dialog-motion.ts`. No submodule imports another submodule or the barrel.

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Targeted: `biome check --write` clean on all six files; `@arcward/ui` `typecheck` clean; `vitest run --project node src/panels/cairns src/dialog-motion.test.ts` `3/3` files, `13/13` tests (`panel-barrel.test.ts` `2`, `cairns.test.ts` `7`, `dialog-motion.test.ts` `4`).
- Merged `origin/main@73d5df69c` with `git merge` (`ae7b36974`, includes the landed `artifacts/panel.ts` split), keeping every prior graduation in `god-files-allowlist.json` with `packages/ui/src/panels/cairns/panel.ts` removed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` on `ae7b36974`:
  - `repo checks`: `24/24` passed in `4.5 s` (including `exports`, `perf-now`, `ui-hygiene`, `no-aw-ui-hidden`, `no-model-names`, and `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `10/10` tasks passed in `45.4 s` (`@arcward/ui:test:node` `77` files / `381` tests incl. `cairns.test.ts`, `panel-barrel.test.ts`, `dialog-motion.test.ts`; `@arcward/tool-check:test:node` `33` / `242`; `@arcward/web:test:node` `501` / `2,985`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on ae7b36974 in 50 s`.
- Browser tests (`cairns.browser.test.ts`, `8` cases incl. the `< 0.2 ms` update budget with 12 projected markers) are left to Stage-2 under a Chromium slot.
- Updated this log and re-verified `env -u CI pnpm check --strict --browser=none` on the final Draft PR commit.

### Stage-2 (`[chromium-slot]`, merged `origin/main@3eca82958`, full check incl. browser tests)
- Merged `origin/main@3eca82958` with `git merge` (`48194260f`), keeping every prior graduation in `god-files-allowlist.json` with `packages/ui/src/panels/cairns/panel.ts` removed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on `48194260f`:
  - `repo checks`: passed in `4.7 s`.
  - `typecheck, lint, Node tests, and build (affected)`: `10/10` tasks passed in `38.1 s` (`@arcward/tool-check:test:node` `33` / `242`; `@arcward/web:test:node` `503` / `2,989`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `browser tests (full: @arcward/ui)`: `58` files / `344` tests passed in `5.5 s`, including `src/panels/cairns/cairns.browser.test.ts` `8/8` (panel update `0.0160 ms`, budget `0.200 ms`).
  - `pnpm check passed on 48194260f in 49 s` (`CHROMIUM_PROCS=0` afterwards).
- Re-verified exact-head `pnpm check` on the final commit before marking `PR #7104` ready.
