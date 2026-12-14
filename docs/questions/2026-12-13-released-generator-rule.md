# How should old world links keep working after the generator changes post-launch?

- Status: answered (see ../decisions/2026-12-13-released-generators-frozen-copies.md)
- Asked: 2026-12-13 by Claude Code (Claude Opus 5.5), for task launch-generator-freeze-prep (#5900)
- Blocks: nothing yet (the first post-launch generator change)

## Context
Decision 0008 promises that links keep opening the same place. `?gen=N` exists in the
address but nothing acts on it. Full write-up: `docs/ops/generator-release.md`, "After
launch".

## Options
a) Frozen copy per release: at each release the generator code is snapshotted into an
   immutable versioned bundle; links with `gen=N` load it, and `main` stays free to change.
b) Change only behind versions: one codebase forever; any change to world output after
   launch must be gated on the version, and every released version is tested on live code.
c) Ask me later: document both, build the golden links and release script, decide before
   the first post-launch generator change.

## Recommendation
a) Many agents change worldgen daily; version gates in every module would slow that
forever and a missed gate breaks old links silently. A frozen bundle costs one build step
per release and a small stable interface. Work continues on (a): `tools/gen-release/src/frozen.ts`.
