# 2026-12-13 launch-generator-freeze-prep (#5900)

Tool: Claude Code, Claude Opus 5.5 (project thread "Prepare the generator freeze").
Task spec: `docs/tasks/launch-generator-freeze-prep.md` (lands with PR #5895). PR #5916.

## What I did

- **Golden links** (`packages/address/src/golden/links-1-dev.json`, 242 links over 55
  rings). Built by `tools/gen-release/src/cases.ts`: all five ring classes (four rings
  each: start, last sector along, both rims, a middle sector with `t` and `look`), 11 rings
  whose class comes from the name, O'Neill `ends=caps` at cylinder size with bands 1, 2, 6
  and 12 plus one bare `ends=caps`, every override alone and combined, eight sector names
  at the edges of the word encoding, seven `?t=` values around the wrap, and pasted forms
  (full URL, capitals, `/w/`, damaged parameters, flags, `gen=`, a failed typo check, a
  non-word). Each records parse or error, canonical link, sector round trip, ring key,
  corrected overrides, place, game time for `t`, and three worldgen samples (height,
  dominant province, water kind and surface).
- **Two checks.** The address half (`packages/address/src/golden/links.test.ts`, 5 tests)
  and the world half (`tools/gen-release/src/golden.test.ts`, 5 tests), because
  `address` (layer 2) cannot import `worldgen` (layer 4). Mutation check: editing one
  height in the fixture fails the world test naming the link and field; editing one
  canonical link fails the address test.
- **`tools/gen-release`**, a new layer-8 workspace package, and the root script
  `pnpm gen-release` (`status`, `snapshot`, `release <N> [--dry-run]`, `checklist <N>`).
  `pnpm golden:update gen-release` runs `snapshot`. Release rules are pure functions in
  `release.ts` with tests.
- **Released generators**: wrote the options in `docs/ops/generator-release.md` as a
  proposed decision (recommended: frozen copy per release), with the hook
  `FROZEN_GENERATORS` in `src/frozen.ts` that the golden test already enforces. Asked Paul
  by card; question file `docs/questions/2026-12-13-released-generator-rule.md`.

## Dry run (local branch `dry-run/gen-release-1`, deleted, not pushed)

1. `pnpm gen-release release 1 --dry-run` failed: the stale `links-1-dev.json` tripped
   the "stale development fixture" test inside the recording run. Fixed in `cli.ts`: a
   release records with `-t` on the recording test only, deletes the dev fixture, then
   runs the whole golden test.
2. Second run passed: `ids.ts` had one line changed, `links-1.json` written with
   `"status": "frozen"` and 242 links, `links-1-dev.json` deleted, checklist printed.
   `pnpm gen-release snapshot` then refused (released version), and
   `GOLDEN_UPDATE=1 GOLDEN_RELEASE=1` refused to rewrite the frozen file. Address test
   passed on the frozen file.
3. Compared with `links-1-dev.json`: places unchanged, every ring key changed, **696 of
   696 samples changed**. `GEN_VERSION` seeds worldgen. After the bump, `ringspec`'s golden
   (1 file) and `worldgen`'s node goldens (11 of 12 files) fail; `rng` and `noise` pass.
   Filed #5923 and asked Paul by card (keep today's worlds vs reshuffle);
   `docs/questions/2026-12-13-launch-reshuffle.md`.

## Measurements

- World golden test: about 5.2 s on this container (242 links, 55 ring contexts, 696
  samples); the vitest transform of worldgen is about two thirds of it.
- Address golden test: under 0.1 s (147 address tests in 1.5 s).
- Fixture: 289 KB formatted JSON.

## Found and filed

- #5923 worldgen: `GEN_VERSION` seeds the world, so the launch bump regenerates every ring.
- #5924 web: address-to-place geometry lives only in `apps/web`; golden links mirror it
  through worldgen's `sectorBoundsFor` (`tools/gen-release/src/record.ts`, `placeOf`).
- #5925 address: links cannot carry the `generator` override, so O'Neill preset links
  open the wrong world. Golden links cover `ends`/`bands` on the default generator only.

## Outside `owns`, and why

- `pnpm-lock.yaml`: the new workspace package's importer block only (21 lines of
  `link:` entries, no third-party package). A fresh `pnpm install` also re-adds pruned
  optional platform binaries; I kept those out.
- `package.json`: one script line, `gen-release`, which the spec names.
- `docs/questions/` (two files) and this log, as AGENTS.md requires.

## Left for later

- The frozen-copy build and `gen=N` routing (after Paul's card), as a task.
- Folding or retiring generation-affecting flags (`class-atmosphere`) before launch: on
  the printed checklist.

## 2026-12-14: review changes (Codex independent review on d4fe3bf)

- Merged `main` (#5924 moved `placeFromAddress` into `@arcward/ringspec`; #5971 added
  `generator=`; #5923 stopped seeding from the version label).
- Place now from `placeFromAddress(spec, a, decodeSector)`; my `placeOf` mirror deleted.
  The ring is built with the app's link-derived inputs (`ringBuildFor`: class atmosphere,
  `?terrainVersion=2`, `?gen=<id>`), recorded per link as `build`. The place also records
  look and altitude.
- New cases: one ring per world generator (27 listed, caps-only ones via presets), the four
  cylinder/topopolis presets with `generator=`, `generator=ring-v1` (canonical drops it),
  `?gen=archipelago-v1`, `terrainVersion=1/2`, positions exactly on sector edges and rims on
  a great ring and a closed cylinder. Generators are all loaded before recording. 270 links,
  77 rings, 780 samples. I reviewed the fixture diff by hand: canonical forms, builds and
  places for the new generator, preset, terrain-version and edge links are as expected.
- `release --dry-run` now lists the files, releases, verifies, then puts every file back
  (`snapshotFiles`, unit-tested). A failed recording or verification also puts every file
  back. Both paths exercised; see the ops doc, "Second dry run".
- After #5923 the bump changes 0 of 780 samples (268 ring keys change, as they name the
  version). Checklist updated to match decision `2026-12-13-launch-keeps-todays-worlds`.
