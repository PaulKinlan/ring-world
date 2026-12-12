# Docs drift pass: capability index size claim — 2026-12-12

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `a084f727..231306e4`
(one merged PR: #5314, the capability registry implementation for #4865, now closed).

## What I did

- Compared #5314 against `docs/tasks/capabilities-registry.md` and `docs/design/39-ai-sidekicks.md`
  sections 1-2: API names and shapes (`defineCapability`, `validateArgs`, `buildSearchIndex`,
  `findTools`, the three surface generators, `META_TOOLS`), effect/surface taxonomies, alias
  handling, `find_tools` limit clamp (1..5), miss logging via the bound observer
  (`sidekick.search.miss`), zero runtime deps, and the search budget (0.00664 ms/search
  measured vs <0.2 ms target) all match.
- Found one refuted number: both docs called the build-time index "a few KB". #5314 measured
  75,737 bytes (~74 KiB) for 100 capabilities with distinct nested schemas, because the index
  interns input schemas and stores summaries for offline results; the test caps the fixture
  at 96 KiB. The old estimate came from a degenerate fixture (one empty schema, 7,322 bytes).
  Filed #5336 and replaced the estimate with the measured figure plus a citation in both
  places. Number fix only; no design or scope change.

## What I checked and left alone

- Design 39's status line "draft for Paul to edit ... nothing here is built yet" is now
  partially stale (registry and search are built), but it is Paul's editorial marker on the
  draft and the sidekick design as a whole (brain, voice, behaviours) is not built. Reported
  as a note on #5336 for Paul / the planning agent; not edited here.
- "The existing 41 tools move into the registry in shards" and the `use_tool` effect/budget
  checks describe the migration tasks (#4866/#4867) and app adapters — future work, correctly
  still in the design. Not drift.
- The task file's step 3 (log misses through `@arcward/obs`) is satisfied by the caller-bound
  `SearchObserver` (the package keeps zero runtime deps); #5314's log documents the binding
  and a real-obs smoke check. Not drift.

## Left unfinished

Nothing for this finding. Migration tasks and app adapters remain with their own issues.
