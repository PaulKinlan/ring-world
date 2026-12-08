# Wave 2 task files re-checked against merged code

Before wave 2 opens, each wave 2 task file's "Consumes" names were compared with what
wave 1 actually merged (the steward rule from RR6).

All names exist as written (`rng`, `transport`, `obs`, `input`, `address`, `content`,
`core`). Three task files changed:

- `ringspec`: rules now read everything from the ring class data (`drawWeight`, ranges,
  `light` options, `starInside`, `sectorSizeM`, `rimWallHeightM`) and never name a
  class, following the open ring classes decision. `presets` is keyed by class id.
- `ui-overlay`: the ring picker gets its preset list from `app-shell` instead of four
  written names.
- `audio-skeleton`: gains a "Consumes" section. It needs no message type, so there is
  no contract change in `core` for it.

Notes passed to the wave 2 threads rather than written into task files: the collector
Worker entry is `apps/collector/src/worker.ts`; input conventions for `sim-core` are in
`packages/input/README.md`; benches run in Chromium or plain Node, not Vitest's Node
project.
