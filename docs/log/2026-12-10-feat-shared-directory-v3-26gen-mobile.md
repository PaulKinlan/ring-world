# 2026-12-10 — Shared Directory v3: 26/26 Live Generator Labels & Slugs, Prototype Safety, Option B Band Helper, Live-Presence Yield, Clean View & Mobile Clamp

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-shared-directory-v3-26gen-mobile`
- **Scope (`apps/web/src/shared-directory/**` + fresh log):**
  - `apps/web/src/shared-directory/model.ts`:
    - Completed `GENERATOR_LABELS` from `20 -> 26/26` live generators (adding `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `bioluminescent-fjords-v1`, and `redwood-calderas-v1`).
    - Added all 6 matching `GENERATOR_SLUGS` tokens with specific `bioluminescent-fjord`/`bioluminescent` and `redwood-caldera`/`redwood` placed before generic `fjord`/`caldera` so slugs infer the exact generator.
    - Exported prototype-safe `hasCuratedDirectoryGenerator(id)` (`Object.hasOwn`) and fixed prototype-key lookup in `resolveDirectoryGeneratorLabel` (`toString`/`constructor`/`__proto__` + deterministic `27+` title-case fallback).
    - Exported `resolveDirectoryOptionBBandPairs` honoring explicit Option A (`bands < 2` -> `0`) while defaulting omitted/non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` to `3` pairs (`3L+3W`).
    - Added `body.aw-clean` to `isCleanViewActive(doc)`.
  - `apps/web/src/shared-directory/boot.ts`:
    - Added `.aw-live-presence:not([hidden])` & `.aw-mcpc-trigger:not([hidden])` downward top-center yields (`108px`/`152px`/`196px`) so `.aw-sd-host` never collides with bare-`/` `Live` presence.
    - Fixed real `6 px` horizontal overflow of `dialog.aw-sd-dialog` on `390×844` mobile by adding `box-sizing: border-box` + post-base `@media (max-width: 600px)` clamp (`width: calc(100vw - 24px); padding: 12px;`).
    - Extended 4-selector Clean View CSS to include `body.aw-clean` and `dialog.aw-sd-dialog` (zero `!important`), and added `forced-color-adjust: auto` inside `@media (forced-colors: active)`.
  - `apps/web/src/shared-directory/shared-directory.test.ts` & `shared-directory.browser.test.ts`:
    - Added Node tests pinning `26/26` live generators, prototype safety, specific slug inference, Option B band normalization, and `body.aw-clean`.
    - Added real Chromium test verifying `1440×900` `0 px` overlap vs `.aw-live-presence` + wide `340px` Share + `? Help` + `⚙ Options` + Compass, `390×844` mobile dialog clamp (`0 px` overflow), and `body.aw-clean` hiding both host and open dialog.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/shared-directory`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/shared-directory/shared-directory.test.ts` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/shared-directory/shared-directory.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
