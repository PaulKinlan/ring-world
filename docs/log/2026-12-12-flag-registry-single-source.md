# Flag registry: one source for URL flags and the settings UI

Tool: Claude Code (Sonnet 5.5). Task: none; found while working on the cylinder light sources (#4846).

## What I did

Added `apps/web/src/flag-hub/flag-registry-single-source.test.ts`. It scans `apps/web/src` and `packages/render/src` for every flag name the code reads (a `*_FLAG = '<name>'` constant or a literal `flags.includes('<name>')`) and fails unless the name is registered where the Flag Hub is built from: a page flag file (`allFlags()`) or a render pass (`PASS_METADATA`, mirrored by `RENDER_PASS_FLAGS`). A name read in code but registered in neither works from a typed link and appears nowhere in the settings UI.

The first run found five such names. I registered two as page flag files, `fly` and `keyboard-look`, and listed three in the test's `NOT_A_SETTING` table with the reason beside each: `scenery-high-only` (a worker-only sentinel), `wb-trees-only` (the trees workbench worker) and `no-internal-pixel-cap` (an opt-out for an always-on budget, which the Flag Hub cannot yet list because it models opt-outs as `no-<listed flag>`).

## Left for follow-up PRs

The flag's definition is still spread over several hand-kept places: the page flag files, `PASS_METADATA`, the `RENDER_PASS_FLAGS` mirror, the catalogue and description overrides in `@arcward/ui` and `flag-hub/presets.ts`, and the default-on lists in `skeleton/wire.ts`. The plan is one `FlagDefinition` per flag, still one file each and found by glob, with the Flag Hub entries, the defaults and the pass flags derived from it. Phase 2 moves the catalogue and deletes the mirror and the override table; phase 3 moves the default-on lists. `no-internal-pixel-cap` is settled in phase 2.
