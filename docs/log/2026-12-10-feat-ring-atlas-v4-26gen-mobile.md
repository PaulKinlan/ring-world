# 2026-12-10 — Ring Atlas v4: Defaulted Option B 3L+3W Teleport Safety, 26/26 Live Generator Landmarks, 3-Tier Top-Center Yields, Clean View & Mobile Clamp

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ring-atlas-v4-26gen-mobile`
- **Scope (`apps/web/src/ring-atlas/**` + fresh log):**
  - `apps/web/src/ring-atlas/types.ts`:
    - Fixed real Option B teleport safety bug in `resolveOptionBStripCount`: omitted/non-finite (`NaN`) `bands` on `ends === 'caps'` + `oneill-banded-v1` now returns `6` strips (`3L+3W`), keeping `resolveAtlasHabitatBadge`, `describeAtlasStrips`, `isAtlasCoordinateOnWindowStrip`, and `resolveSafeAtlasTeleport` (walk-mode snap-to-land) 100% safe while honoring explicit Option A (`bands: 1` -> `0`) and open rings (`0`).
    - Added curated peak & coast landmark titles covering all `26/26` live registered generators (`ATLAS_GENERATOR_LANDMARK_TITLES`, incl. `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`), exported `Object.hasOwn`-safe `hasCuratedAtlasGenerator(id)`, and preserved deterministic `27+` fallback.
  - `apps/web/src/ring-atlas/boot.ts`:
    - Added strictly increasing bare `body:has(...) .aw-atlas-trigger` 3-tier top-center yield stack (`108px -> 152px -> 196px`) covering `.aw-oneill-pill`, `.aw-first-light`, `.aw-live-presence`, and `.aw-mcpc-trigger`.
    - Fixed real `6 px` horizontal overflow of `dialog.aw-atlas-dialog` on `390×844` mobile via `box-sizing: border-box` + post-base `@media (max-width: 600px)` clamp (`width: calc(100vw - 24px); padding: 12px;`).
    - Extended 4-selector Clean View CSS to include `body.aw-clean` and `dialog.aw-atlas-dialog` (zero `!important`).
  - `apps/web/src/ring-atlas/ring-atlas.test.ts` & `ring-atlas.browser.test.ts`:
    - Added Node tests pinning `26/26` live generators from `listWorldGenerators()`, prototype safety, `27+` fallback, defaulted Option B walk-mode snap-to-land safety, and CSS guards.
    - Added Chromium assertions verifying 3-tier top-center stacking (`108px -> 152px -> 196px`) with `0 px` overlap vs `.aw-live-presence`, `.aw-oneill-pill`, `.aw-first-light`, wide `340px` Share, `? Help`, `⚙ Options` & Compass at `1440×900`, `390×844` mobile dialog `0 px` overflow, and `body.aw-clean` hiding both trigger and open dialog.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/ring-atlas`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/ring-atlas/ring-atlas.test.ts` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/ring-atlas/ring-atlas.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
