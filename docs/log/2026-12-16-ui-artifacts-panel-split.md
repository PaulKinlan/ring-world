# Session Log: Modularize `packages/ui/src/panels/artifacts/panel.ts` (#7077)

- **Issue:** `#7077` (`Refs #5374`)
- **Branch:** `antigravity/ui-artifacts-panel-split-7077`

## What changed

Split the 1,437-LOC god file `packages/ui/src/panels/artifacts/panel.ts` into cohesive, strictly acyclic `<= 600` LOC submodules under `packages/ui/src/panels/artifacts/panel/`, preserving 100% of value/type exports, byte-identical CSS (Clean View, progressive dialog motion, reduced-motion, forced-colors), 3-pass layout-batched marker projection (`#1182`), `<dialog>` focus restore / Escape / `cancel` handling, `artifacts.test.ts`, `artifacts.browser.test.ts`, and the `public.ts` API:

1. `packages/ui/src/panels/artifacts/panel/styles.ts` (`430` LOC) — `ARTIFACTS_CSS`, copied byte-for-byte from the original (`diff` against `origin/main` is empty).
2. `packages/ui/src/panels/artifacts/panel/markers.ts` (`281` LOC) — `ArtifactMarkerSlot`, the diamond / arrow SVG builders, `createArtifactMarkersLayer`, and `projectArtifactMarkers` (write / read / write passes unchanged).
3. `packages/ui/src/panels/artifacts/panel/cards.ts` (`131` LOC) — `createArtifactArrivalStrip` (shared-arrival status + Dismiss) and `createArtifactInspectorCard` (bottle / chime details with Track, Copy Permalink, Remove).
4. `packages/ui/src/panels/artifacts/panel/composer.ts` (`392` LOC) — `deepActiveElement` and `createArtifactComposerDialog` (`KeyY` `<dialog>`: bottle phrase wheel, chime scale / material, preview, nonce-deduped status with `info` toast + close, focus restore).
5. `packages/ui/src/panels/artifacts/panel.ts` (`392` LOC; was `1,437`) — Barrel re-exporting `ARTIFACTS_CSS` and default-exporting `panel`, which holds state and orchestrates the rAF loop, snapshot application, and teardown.
6. `packages/ui/src/panels/artifacts/panel-barrel.test.ts` (`69` LOC) — Locks runtime export parity (`ARTIFACTS_CSS`, `default`), the `<= 600` LOC ceiling per module, an acyclic import DAG, and zero `performance.now()`.
7. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"packages/ui/src/panels/artifacts/panel.ts": 1437` (`-1,437` cap LOC).

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Targeted: `@arcward/ui` `typecheck` clean; `vitest --project node src/panels/artifacts src/dialog-motion.test.ts` `3/3` files, `13/13` tests.
- Merged `origin/main@585a102ab` cleanly (includes the landed `echo-stones/panel.ts` split).
- First full run on `8be48e25d` failed `repo checks` / `dead-code`: `markers.ts` exported the module-internal `makeArtifactIconSvg`. Fixed in `6a1f26dfb` by keeping `makeArtifactIconSvg`, `makeArrowSvg`, and the composer's `deepActiveElement` module-private.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` on `6a1f26dfb`:
  - `repo checks`: `24/24` passed in `5.4 s` (including `dead-code`, `max-loc`, `ui-hygiene`, `no-aw-ui-hidden`, and `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `10/10` tasks passed in `45.7 s` (`@arcward/ui:test:node` `76` files / `379` tests incl. `artifacts.test.ts`, `panel-barrel.test.ts`, `dialog-motion.test.ts`; `@arcward/tool-check:test:node` `33` / `242`; `@arcward/web:test:node` `499` / `2,979`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on 6a1f26dfb in 52 s`.
- Updated this log and re-verified `env -u CI pnpm check --strict --browser=none` on the final Draft PR commit.

### Stage-2 (`[chromium-slot]`, merged `origin/main@30c73bfdd`, full check incl. browser tests)
- Merged `origin/main@30c73bfdd` with `git merge` (`4d16c2caa`), keeping every prior graduation in `god-files-allowlist.json` with `packages/ui/src/panels/artifacts/panel.ts` removed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on `4d16c2caa`:
  - `repo checks`: passed in `4.4 s`.
  - `typecheck, lint, Node tests, and build (affected)`: `10/10` tasks passed in `38.6 s` (`@arcward/ui:test:node` `76` files / `379` tests; `@arcward/tool-check:test:node` `33` / `242`; `@arcward/web:test:node` `501` / `2,985`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `browser tests (full: @arcward/ui)`: `58` files / `344` tests passed in `5.5 s`, including `src/panels/artifacts/artifacts.browser.test.ts` `5/5` (panel update budget with 12 projected markers).
  - `pnpm check passed on 4d16c2caa in 49 s` (`CHROMIUM_PROCS=0` afterwards).
- Re-verified exact-head `pnpm check` on the final commit before marking `PR #7079` ready.
