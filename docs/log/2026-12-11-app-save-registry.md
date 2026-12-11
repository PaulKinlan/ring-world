# 2026-12-11: app-save-registry (#4912, idea W8 "Keep your world")

Claude Code (Fable 5.2), thread "Build the save registry". Task file
`docs/tasks/app-save-registry.md`, design `docs/design/48-keep-your-world.md`. PR 4963.

## What was built

`apps/web/src/save-registry/`: `registerSave`, `listSaves`, a table of every store
(`stores.ts`), storage-layer dump, validate and restore (`storage.ts`), and four test files.
Nothing in the page imports it yet, so the default page is unchanged and no flag was needed;
`world-file` arrives with `web-world-file` (#4914).

## Inventory

How it was taken: a search of `apps/web/src` and `packages/*/src` for `localStorage`,
`sessionStorage`, `indexedDB`, `navigator.storage.getDirectory` and `caches.open` (82 files),
then every key, prefix, database, folder and cache name they use. 51 stores: 40 that go into
a world file (7 world, 21 progress, 12 settings) and 11 that never do (5 device, 4 cache,
2 session). `*` marks a prefix with the ring key after it.

| Store | Kind | Owner | Where (area: name) | Holds | Cap per record | After a 10 s start | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `digging` | world | `apps/web/src/digging` | idb: `arcward-digging-v1`, opfs: `arcward-digging` | Holes and tunnels dug, per ring | 1 MiB per ring | nothing written | registered |
| `building` | world | `apps/web/src/building` | local: `arcward:building:*` | Structures built, per ring | 256 KiB per ring | nothing written | registered |
| `cairns` | world | `apps/web/src/cairns` | idb: `arcward-cairns`, opfs: `arcward-cairns` | Signal cairns placed, with their notes, per ring | 512 KiB per ring | nothing written | registered |
| `world-markings` | world | `apps/web/src/world-markings` | idb: `arcward-world-markings`, opfs: `arcward-world-markings` | Trail marks left on the ground, per ring | 256 KiB per ring | nothing written | registered |
| `echo-stones` | world | `apps/web/src/echo-stones` | idb: `arcward-echo-stones`, opfs: `arcward-echo-stones` | Echo stones placed, per ring | 64 KiB per ring | nothing written | registered |
| `artifacts` | world | `apps/web/src/artifacts` | idb: `arcward-artifacts`, opfs: `arcward-artifacts` | Artifacts found and moved, per ring | 512 KiB per ring | nothing written | registered |
| `gear` | world | `apps/web/src/gear` | local: `arcward.gear.v1.*`, opfs: `arcward.gear.v1.*` | Gear carried, beacons deployed and transit repaired, per ring | 256 KiB per ring | nothing written | registered |
| `atlas` | progress | `apps/web/src/atlas-store` | idb: `arcward-atlas` | The survey atlas: what has been explored, per ring | 8 MiB per ring | database opened, no record yet | registered |
| `field-journal` | progress | `apps/web/src/journal` | idb: `arcward-field-journal-v1`, opfs: `arcward-field-journal` | Field journal entries, per ring | 2 MiB per ring | nothing written | registered |
| `expedition-journal` | progress | `apps/web/src/expedition-journal` | local: `arcward.journal.v1` | Distance walked and journey milestones | 1 MiB | 606 B | registered |
| `expedition` | progress | `apps/web/src/expedition` | local: `arcward.expedition.v1:*` | Expedition goals reached, per ring | 1 MiB per ring | nothing written | registered |
| `field-guide` | progress | `apps/web/src/field-guide` | local: `arcward.fieldguide.v1` | Field guide entries discovered | 1 MiB | 55 B | registered |
| `fauna-sightings` | progress | `apps/web/src/fauna` | local: `arcward.fauna.sightings.v1` | Creatures sighted | 1 MiB | 79 B | registered |
| `ring-codex` | progress | `apps/web/src/ring-codex` | local: `arcward.ring-codex.discoveries.v1` | Landmarks discovered, per ring | 1 MiB | nothing written | registered |
| `lore-decoder` | progress | `apps/web/src/lore-decoder` | local: `arcward:lore-decoder:*` | Inscriptions studied and decoded, per ring | 64 KiB per ring | nothing written | registered |
| `universe` | progress | `apps/web/src/system-space` | local: `arcward.universe.v1` | Rings and star systems discovered | 1 MiB | nothing written | registered |
| `survival-inventory` | progress | `apps/web/src/survival` | local: `arcward.survival.v1.*` | Survival pack contents, per ring | 1 MiB per ring | nothing written | registered |
| `survival-progress` | progress | `apps/web/src/survival` | local: `arcward.survival.progress.v1.*` | Survival progression, per ring | 1 MiB per ring | nothing written | registered |
| `ring-atlas-bookmarks` | progress | `apps/web/src/ring-atlas` | local: `arcward.atlas.v1` | Places bookmarked on the ring map | 1 MiB | nothing written | registered |
| `fast-travel` | progress | `apps/web/src/fast-travel` | local: `arcward.fasttravel.v1` | Fast travel bookmarks, per ring | 1 MiB | nothing written | registered |
| `waypoints` | progress | `apps/web/src/waypoints` | local: `arcward.waypoints.v1:*` | Pins dropped, per ring | 1 MiB per ring | nothing written | registered |
| `vista-bookmarks` | progress | `packages/ui/src/panels/share` | local: `arcward.vista-bookmarks.v1` | Saved vistas | 1 MiB | nothing written | registered |
| `flight-trials` | progress | `apps/web/src/flight-trials` | local: `arcward.flight-trials.pb.v1` | Best times on flight trial courses | 1 MiB | nothing written | registered |
| `craft-ghost` | progress | `apps/web/src/craft-ghost` | local: `arcward:craft-ghost:pb:v1:*` | Best-run ghost recordings, per ring | 1 MiB per ring | nothing written | registered |
| `craft-boost-gates` | progress | `apps/web/src/craft-boost-gates` | local: `arcward:craft-boost-gates:v1:*` | Best boost gate times, per ring | 1 MiB per ring | nothing written | registered |
| `rim-scanner` | progress | `apps/web/src/rim-scanner` | local: `arcward.rim-scanner.v1` | Rim scanner records | 1 MiB | nothing written | registered |
| `spin-horizon` | progress | `apps/web/src/spin-horizon` | local: `arcward.spin-horizon.v1` | Spin horizon records | 1 MiB | nothing written | registered |
| `boost-router` | progress | `apps/web/src/boost-router` | local: `arcward.boost-router.v1` | Boost router records | 1 MiB | nothing written | registered |
| `options` | settings | `packages/ui/src/panels/options` | local: `arcward.options.v1` | Options: controls, look and feature choices | 1 MiB | nothing written | registered |
| `a11y` | settings | `packages/ui/src/panels/a11y-settings` | local: `arcward.a11y.v1` | Accessibility settings | 1 MiB | nothing written | registered |
| `audio-mute` | settings | `packages/ui/src/panels/audio-captions` | local: `arcward.audio.muted.v1` | Sound muted or on | 64 B | nothing written | registered |
| `audio-captions` | settings | `packages/ui/src/panels/audio-captions` | local: `arcward.ui.audioCaptions` | Sound captions on or off | 64 B | nothing written | registered |
| `sound-mixer` | settings | `apps/web/src/sound-mixer` | local: `arcward.soundmixer.v1` | Sound mixer levels | 1 MiB | nothing written | registered |
| `ambient-mixer` | settings | `apps/web/src/ambient-mixer` | local: `arcward.ambient-mixer.v1` | Ambient sound mixer levels | 1 MiB | nothing written | registered |
| `outpost-radio` | settings | `apps/web/src/outpost-radio` | local: `arcward.outpost-radio.freq.v1` | Radio frequency last tuned | 64 B | nothing written | registered |
| `arch-lens` | settings | `apps/web/src/arch-lens` | local: `arcward.arch-lens.v1` | Arch lens preferences | 1 MiB | nothing written | registered |
| `presence-prefs` | settings | `apps/web/src/presence` | local: `arcward:sky-arch-beacons:v1` | Sky arch beacon preferences | 1 MiB | nothing written | registered |
| `echo-stones-policy` | settings | `apps/web/src/echo-stones` | local: `arcward.echoStones.policy` | Echo stones play by themselves or when asked | 64 B | nothing written | registered |
| `dismissed-hints` | settings | `packages/ui/src/panels/controls-hint` | local: `arcward.ui.dismissedHints` | Control hints already dismissed | 1 MiB | nothing written | registered |
| `lock-hints` | settings | `packages/ui/src` | local: `aw-lock-hint-seen`, local: `aw-lock-esc-tip` | How often the click-to-look hints have been shown | 64 B | nothing written | registered |
| `quality-preset` | device | `apps/web/src` | local: `arcward.quality-preset.v1` | Graphics level chosen or stepped down to on this machine | not exported | nothing written | registered |
| `lighter-graphics-offer` | device | `apps/web/src/perf-offer` | local: `arcward.lighter-graphics.v1` | Answer to the lighter graphics offer on this machine | not exported | nothing written | registered |
| `telemetry-notice` | device | `packages/ui/src/panels/telemetry-notice` | local: `arcward.ui.telemetryNoticeDismissed` | That the telemetry notice was read in this browser | not exported | nothing written | registered |
| `resume-spot` | device | `apps/web/src/offline-cache` | local: `arcward.resume.v1`, session: `arcward.resume.v1` | Where to resume after a closed or discarded tab | not exported | nothing written | registered |
| `obs-alive` | device | `packages/obs/src/unclean-exit` | local: `arcward.obs.alive:*` | Markers that spot a tab that died without closing | not exported | nothing written | registered |
| `worldgen-cache` | cache | `apps/web/src/integration` | opfs: `arcward-worldgen-cache-v1` | Generated terrain tiles | not exported | nothing written | registered |
| `tile-cache` | cache | `apps/web/src/workers` | opfs: `arcward-tile-cache*` | Generated tile pack files | not exported | nothing written | registered |
| `asset-cache` | cache | `apps/web/src/sw.ts` | cache: `arcward-immutable-v1`, cache: `arcward-manifests-v1`, cache: `arcward-build-*`, cache: `arcward-assets-v1` | Game files kept for fast and offline starts | not exported | nothing written | registered |
| `offline-cache-meta` | cache | `apps/web/src/offline-cache` | local: `arcward.offline-cache.meta.v1` | Bookkeeping for the asset cache | not exported | nothing written | registered |
| `fresh-nav` | session | `apps/web/src/flags` | session: `arcward.ui.freshNav` | Marks a ring change made from the ring picker | not exported | nothing written | registered |
| `tour` | session | `packages/ui/src/panels/ring-picker` | session: `arcward.ui.tour` | Marks a ring tour in progress | not exported | nothing written | registered |

Missing: none. Every store found is registered. No issue for a store owner was needed,
because the registry reads storage directly instead of asking each store for a new function
(proposed decision `2026-12-11-save-registry-reads-storage-directly`; the task file expected
an issue per store without a "read everything" function, which would have been about 30).

### Sizes

The task asks for the size of each store after an hour of play. That was not measured: this
session has only a headless browser on a software GPU and nobody to play. What was measured
is the column "After a 10 s start": the default page (`/r/tessaly-dawn/ba-bil`, low quality,
default flags) booted in Chromium by `completeness.browser.test.ts`, sizes from
`recordBytes`. The caps are each store's own limit from its source, so the worst case for one
ring is about 19 MiB if every per-ring store were full (the atlas has no cap of its own; the
registry gives it 8 MiB). An hour-long number needs a real session: play, then run
`listSaves({ exportedOnly: true })` and sum `recordBytes` over each `dump()`. The Options
buttons (#4914) are the natural place to show it.

## Decisions and departures

- Proposed decision `2026-12-11-save-registry-reads-storage-directly` (above).
- The registry classes each store. `device`, `cache` and `session` stores are listed but never
  exported or restored. The telemetry notice is `device` on purpose: a file from someone else
  must not answer it for you. Graphics level and the lighter-graphics answer are `device`
  because they are wrong on another machine.
- `holdsText` marks the stores whose records can hold text a person typed (cairns, markings,
  echo stones, artifacts, journal, bookmarks, waypoints), for the "imported text is foreign"
  rule in design 48 and issue #4860.
- Table names are literals, checked against the source by a test, so loading the registry
  does not load 30 features.

## Checks

- `registry.test.ts` 10 tests, `stores.test.ts` 4 tests (Node); `storage.browser.test.ts`
  6 tests, `completeness.browser.test.ts` 1 test (Chromium, about 10 s).
- The source scan was checked by deleting three entries from the table: it failed, naming
  them.
- The completeness test saw the default page use `arcward-atlas` (IndexedDB) and the
  `arcward.journal.v1`, `arcward.fieldguide.v1` and `arcward.fauna.sightings.v1` keys.

## Learned

- Browser test files share one browser profile and run up to four at a time, so a test
  cannot clear storage or assume that what it lists is its own. The completeness test
  watches this page's own calls strictly and holds the shared listing only to names that
  start with `arcward` or `aw-`.
- Opening a database by name to read it creates it empty if it is missing, which would
  stop its owner's upgrade from ever running. The dump aborts that upgrade; the restore
  creates the tables the way the owner does (the schema is in the table).
- `gear` writes the same record to localStorage and to a file at the root of the private
  file system (`arcward.gear.v1.<ring>.json`), the only store with root files.
- Two stores use keys outside the `arcward` naming: `aw-lock-hint-seen` and
  `aw-lock-esc-tip` (`packages/ui/src/mount.ts`).

## Left unfinished

- Sizes after an hour of play (above).
- Merging inside one ring (two atlases of the same ring) is not done.
- Next: `app-world-file-format` (#4913), then `web-world-file` (#4914).
