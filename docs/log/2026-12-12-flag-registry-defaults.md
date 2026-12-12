# Flag registry phase 3: default-on membership comes from each flag's own definition

Tool: Claude Code (Sonnet 5.5). Task: none; phase 3 of the flag registry refactor started in `2026-12-12-flag-registry-single-source.md` and continued in `2026-12-12-flag-registry-catalogue.md`.

## What I did

`FeatureFlag` (`apps/web/src/skeleton/flags.ts`) takes an optional `defaults: { group, order }`. `group` is a `DefaultGroup` (`baseline-render`, `m15-hifi`, `core`, `living-ring`, `world-objects`, `docked-tools`, `scenery`, `bare-root-lazy`); `order` is the flag's position in the group's list, unique within the group.

Thirty-five page flag files now declare it, each in its own file and found by the existing glob: the seven `core` flags, four of the `m15-hifi` stack (`render-hifi`, `atmo-hifi`, `micro-life`, `sky-delighters`), the ten living-ring flags, the five world-objects flags, the five docked tools and the four bare-root lazy flags.

The new `apps/web/src/skeleton/default-flags.ts` holds what each group does in one `Record<DefaultGroup, DefaultGroupPolicy>` (a new group does not compile until it says): the umbrella opt-out (`no-living-ring`, `no-scenery`), whether a low-quality start drops it, whether `no-render-hifi` drops it, and whether it is part of the game page's default list at all (the bare-root lazy flags have their own resolver). It also derives `DEFAULT_FLAGS_BY_GROUP` from `allFlags()`, the render-only entries and the scenery names, and throws on a name listed twice or two names sharing an `order` in a group.

`wire.ts` derives `M15_HIFI_VISUAL_FLAGS`, `LIVING_RING_DEFAULT_FLAGS`, `WORLD_OBJECTS_DEFAULT_FLAGS`, `DOCKED_TOOLS_DEFAULT_FLAGS` and `SKELETON_DEFAULT_FLAGS` from it, and `resolveSkeletonDefaultFlags` now walks the policy table instead of five hand-written set checks. `bare-launchers.ts` derives `BARE_ROOT_LAZY_WORKER_FLAGS` the same way. All the exports keep their names and places.

## What I measured

On the phase 2 head I captured `resolveSkeletonDefaultFlags` for 416 inputs: an empty request, `no-living-ring`, `no-scenery`, `no-render-hifi`, `-render-hifi`, `render-hifi`, `render-hifi` with `no-render-water`, two umbrella combinations, `no-<flag>` and `-<flag>` for every default flag, each with and without `lowStart`; plus `resolveBareRootWorkerFlags` for hud true and false with an empty request, `no-ui-onboarding-and-privacy`, `no-craft` and `-digging` with `no-building`; plus the `SKELETON_DEFAULT_FLAGS` array itself. After the change the same throwaway test produced a file that is byte-identical (`cmp`, 485598 bytes, sha1 `595e127de0c5593d5600252ab2f5a1def5bf9d41`), so every array has the same content in the same order. The throwaway test is not committed. The README flags table did not change (`pnpm --filter @arcward/web flags:doc` left no diff), so its default column is byte-identical.

## What I kept, and why

- **Render-only names stay in a list.** `render-sky`, `render-atmosphere`, `render-terrain` and twelve of the sixteen M1.5 passes have no page flag file. A render pass's flag is registered in `PASS_METADATA` in `@arcward/render`, which is itself one central record in another package; moving the default membership there would touch that package and still be a list. They stay as `RENDER_ONLY_DEFAULTS` in `default-flags.ts`, with the same `{ name, group, order }` shape as a page flag's `defaults`. I did not invent empty page files to move names. `default-flags.test.ts` fails if one gains a page file (it then moves into that file) or stops being a render pass flag.
- **Scenery stays in `scenery-defaults.ts`.** All fifty-one names are render passes, and that module is imported by the render worker, which must not depend on this app's flag files (its header says so). `default-flags.ts` reads it. The same test requires each to be a render pass flag with no page file.
- **`order` stays.** The acceptance for this phase was an identical array in the same order, and the old lists are not alphabetical, so the order has to live somewhere. It sits on the flag file, on the same scale as the render-only entries that interleave with it in the M1.5 group. Nothing in the repo depends on the order beyond tests that compare arrays; it could be dropped later in favour of sorting by name, at the cost of a one-time reorder of the worker flag list.
- **`defaults` is not `defaultEnabled`.** `defaultEnabled` makes `flagsOn` apply a file's `apply()` with no name in the flag list; `defaults` puts the name into the list that reaches the workers. The living-ring and similar flags need the second, as `wire.ts` explained. The two are documented side by side in `flags.ts`; they are different mechanisms and I did not merge them (`craft` has both).
- **The umbrella names** (`living-ring`, `scenery`) are constants in `default-flags.ts` and still re-exported from `wire.ts`.
- **No flag is in two groups** (`group` is one value, and a name in a render-only entry and a page flag throws).

## Docs

`docs/ops/skeleton.md` ("Adding your flag") says where default-on membership lives, what `defaults` takes and why a render-only default is not a field.

## Entry-chunk and cold-boot bundle cost

Measured with `pnpm --filter @arcward/web build` on an Apple M3, then gzip level 9 and brotli quality 11 over `apps/web/dist/assets/*.js`, on `673cc8ef` (phase 2) against `b9619842` (this change plus the `internal-pixel-cap` flag). "Entry" is the module script `index.html` loads (`main`); "cold" is the 13 files `index.html` loads or preloads, where the flag files and `default-flags.ts` land.

| | phase 2 raw / gzip / brotli | this head raw / gzip / brotli | delta |
| --- | --- | --- | --- |
| entry chunk (`main`) | 4,846 / 1,807 / 1,562 B | 4,846 / 1,803 / 1,559 B | 0 / -4 / -3 B |
| cold-boot files (13) | 475,185 / 156,659 / 134,158 B | 478,385 / 157,397 / 134,791 B | +3,200 / +738 / +633 B |
| all JS shipped | 19,866,960 / 7,408,310 / 6,485,302 B | 19,870,205 / 7,409,074 / 6,485,737 B | +3,245 / +764 / +435 B |

The `main` entry chunk is unchanged. The growth is in the cold-boot set, about 0.7 kB gzip (0.6 kB brotli), below the 1 to 2 kB the static estimate gave; Comparing the two builds file by file does not isolate a holder: the bundler re-partitions the shared chunks between them (the largest per-chunk differences run to tens of kB in both directions and cancel), so the aggregate rows above are the measurement and a per-chunk attribution is not meaningful.

## `no-internal-pixel-cap` is a registered flag

The renderer's internal pixel budget is on by default and `?flags=no-internal-pixel-cap` turns it off (`packages/render/src/frame/hifi-hooks.ts`). The Flag Hub reads every `no-` token as the opt-out of a listed flag, so the name could not be listed on its own and the guard test carried it as an exemption. It is now a default-on page flag, `internal-pixel-cap` (`defaultEnabled`, with a `hub` listing and no page code), so the hub shows it on and writes `no-internal-pixel-cap` when it is switched off, which is the token the renderer already reads. No renderer code or default changed. The guard test accepts a read of `no-<flag>` when `<flag>` is registered, and the exemption is gone.
