# Flag registry phase 2: the Flag Hub catalogue is derived from each flag file

Tool: Claude Code (Sonnet 5.5). Task: none; phase 2 of the flag registry refactor started in `2026-12-12-flag-registry-single-source.md`.

## What I did

`FeatureFlag` (`apps/web/src/skeleton/flags.ts`) takes an optional `hub`: `label`, `milestone` (a `FlagHubMilestoneId`), an optional `description` that defaults to `turnsOn`, and optional `implies`. Every flag that the settings UI curated now declares its own listing in its own file: the 55 `FLAG_HUB_CATALOG` entries, the 43 flags that only had a description override and were listed under "Other", and `flag-hub` itself (99 files in all). The override text won over the catalogue text before, so it is the text that moved.

`buildWebEntries` in `apps/web/src/flag-hub/presets.ts` now lists, in order, the flags that declare a `hub` (in `allFlags()` order), the render spectacle entries, then every other discovered flag as before. `ENTRY_DESCRIPTION_OVERRIDES`, `hasCuratedFlagHubDescription` and the explicit `flag-hub` entry are deleted.

In `@arcward/ui`, `FLAG_HUB_CATALOG` is gone. With no `entries` the panel and `normalizeFlagHubDetail` list none, and `applyPresetToFlags` requires the `catalog` it expands implied flags from. The ui tests use `flag-hub.fixture.ts`; the checks that were really about the web app's flags moved to `apps/web/src/flag-hub/flag-listing.test.ts`, which also fails on a `hub.milestone` that is not a real milestone id, an implied flag with no flag file, and an entry with neither a flag file nor a render pass behind it. `docs/ops/skeleton.md` ("Adding your flag") now says the `hub` field is where the settings UI entry lives.

## What I measured

I captured `buildWebEntries(<every allFlags() entry>)` (the entries the Flag Hub shows at runtime) on the phase 1 head and again after the change, with a throwaway vitest that wrote both lists to JSON: 188 entries each, the same ids, and no difference in id, label, milestone, description or implies for any of them. `WEB_FLAG_HUB_ENTRIES` itself went from 77 to 120 entries: the 43 flags with a curated description are now in it directly, and no existing entry changed.

One visible difference: within a milestone the entries are now in flag-name order, not the hand-ordered catalogue order, because a flag file has no position. Adding an `order` field would reintroduce a hand-kept number per file, so I did not.

Checks ran on m3 at the pushed head: `pnpm check` repo checks, web and ui typecheck, biome on the changed files, all web node tests (365 files), the ui flag-hub node and browser tests, the web flag-hub browser test, and `flags:doc` (README unchanged). The one `pnpm check` failure left is `tools/bench` visual baseline comparison (`ref-first-light` and others), which fails identically on the phase 1 head on that host (a different GPU from the baseline's). The IP hygiene ledger moved one `ringworld` match (the "Ringworld Flight" label) from `flag-hub/presets.ts` to `flags/ringworld-flight.ts`.

## Cold-boot bundle cost

The 99 `hub` literals are part of every flag file, and flag files are eager-globbed into the main chunk, while the catalogue and the description overrides they replace were in lazy chunks. Measured with `pnpm --filter @arcward/web build` on an Apple M3 and `zlib.gzipSync` at level 9 over `apps/web/dist/assets/*.js`, on `0b21c35a` (before this change) against `673cc8ef` (this change plus the earlier review fix); "cold" is the 13 files `index.html` loads or preloads:

| | before | after | delta |
| --- | --- | --- | --- |
| cold-boot JS, raw | 459,520 B | 475,185 B | +15,665 B |
| cold-boot JS, gzip -9 | 152,113 B | 156,671 B | +4,558 B (+3.0%) |
| all JS, gzip -9 | 7,408,339 B | 7,408,616 B | +277 B |

So about 4.6 kB gzip moves from lazy chunks into every page load, and the total shipped is unchanged within 0.01%. That is the cost of keeping each flag's settings listing in its own file; moving the `hub` data back into a lazily imported module per flag would restore the cold-boot size at the price of one dynamic import per flag file, which this change does not do.

## What I left

- `RENDER_PASS_FLAGS` and its parity test in `skeleton/wire.test.ts` stay. `PASS_METADATA` lives in `packages/render/src/frame/passes-lazy.ts` beside the `import.meta.glob('../*/pass.ts')` loader map, and the package exports only its barrel (`"exports": { ".": "./src/index.ts" }`), so any import of it from the boot chunk goes through the barrel. Deriving the mirror cleanly means splitting the metadata into its own module in `packages/render` with a subpath export, which is a change to another package and to its parity test, not a derivation inside `apps/web`.
- `WAVE_600_700_RENDER_SPECTACLE_ENTRIES` stays: those entries have no page flag file to carry a `hub`, and `PASS_METADATA` has no label or milestone. They would move with the render metadata above.
- `no-internal-pixel-cap` stays exempt in `flag-registry-single-source.test.ts`, with a precise reason. The Flag Hub reads every `no-` token as the opt-out of a listed flag (`isOptOutToken` drops it from the on set), so a page flag file with that name could never show as on. The honest registration is a default-on `internal-pixel-cap` flag that the render hook (`packages/render/src/frame/hifi-hooks.ts`) reads, which moves a read out of `packages/render`.
- Phase 3 (the default-on lists in `skeleton/wire.ts`) is untouched.
