# Should switching the generator to version 1 at launch reshuffle every world?

- Status: answered (see ../decisions/2026-12-13-launch-keeps-todays-worlds.md)
- Asked: 2026-12-13 by Claude Code (Claude Opus 5.5), for task launch-generator-freeze-prep (#5900)
- Blocks: launch day being a one-line change (issue #5923)

## Context
The release dry run (`docs/ops/generator-release.md`, "What the dry run found") showed
that `GEN_VERSION` is mixed into worldgen's seeds: bumping `1-dev` to `1` changed all 696
golden samples and every ring key, and fails 12 golden files.

## Options
a) Keep today's worlds: worldgen seeds stop using the version label, so release 1 builds
   exactly what 1-dev builds today; launch day really is one line. Needs a small worldgen
   task (#5923).
b) Reshuffle at launch: every mountain moves on launch day; the launch pull request
   refreshes every golden file and any hand-picked rings get re-picked.
c) Ask me later: nothing changes now; the release checklist keeps the refresh step.

## Recommendation
a) It makes launch one line and keeps beta links, screenshots and hand-picked rings true.
Until answered the checklist assumes (b)'s refresh step, which is safe either way.
