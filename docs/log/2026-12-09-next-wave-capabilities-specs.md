# Next-Wave Capabilities, Performance & Exploration Specs

**Who:** `[antigravity hydrogen-l-tf-high]`
**Branch:** `antigravity/docs-next-wave-capabilities-specs`

## Summary

Authored 4 implementation-ready, flag-gated task specifications in `docs/tasks/` matching `docs/tasks/README.md` and `tools/check/src/tasks.ts`, leaving `docs/design/README.md` and `docs/design/06-open-decisions.md` untouched:

1. [`docs/tasks/feat-craft-boost-gates.md`](../tasks/feat-craft-boost-gates.md) (`?flags=craft-boost-gates`) — Procedural airborne boost rings & Flycycle/Ship valley speed-trial courses (`wave: 25`, zero `packages/core` breaking changes).
2. [`docs/tasks/feat-sky-patrol-and-soaring-fauna.md`](../tasks/feat-sky-patrol-and-soaring-fauna.md) (`?flags=sky-patrol`) — High-altitude soaring flocks & Niven-inspired sky-rider encounters (`wave: 25`, integrating `FaunaPass`, `AudioCaptions`, and `SurveyLens`).
3. [`docs/tasks/perf-metal3-gpu-scoreboard-and-timer-fix.md`](../tasks/perf-metal3-gpu-scoreboard-and-timer-fix.md) — Automated Apple Metal 3 / WebGPU per-pass GPU scoreboard (`tools/bench`) and `PostPass` `autoExposure: false` TBDR timestamp-overlap fix (`#5060`).
4. [`docs/tasks/feat-photo-mode-timelapse.md`](../tasks/feat-photo-mode-timelapse.md) (`?flags=photo-mode`) — Cinematic Photo & Ring-Day Timelapse Mode with solar scrubber, framing controls, `#5106` keyboard guards, and Ring-Address postcard export.

## Verification

- `node tools/check/src/cli.ts`: PASS (validates all task front matter, unknown `depends_on` references, cycles, and repo invariants).
- `pnpm biome check .`: PASS.
