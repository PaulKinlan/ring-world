---
id: web-across-the-ring-defaults
title: "Turn on fast travel, building and the lore decoder by default (with real-GPU numbers)"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/skeleton/default-flags.ts         # the three lines only
  - apps/web/src/flags/transit.ts
  - apps/web/src/flags/building.ts
  - apps/web/src/flags/lore-decoder.ts
depends_on: []
critical_path: false
size: M
design: [13-fast-travel.md, 10-digging-and-building.md, 28-lore-and-discovery.md]
---

## Goal

Gap G8. Paul asked to enable as much as possible by default (2026-12-11). Turn on `transit`,
`building` and `lore-decoder` at High quality, following the default-on rules in
`/flags-on-by-default` and the M3 exit-gate evidence format.

## Steps

1. Measure on a real GPU (not SwiftShader) at 1440p High, with and without each flag, on the
   same commit, ring, place and time: `gpuSum` p50/p95, `sim.tick`, cold-boot bytes and main
   thread time on `/`. Over budget = leave it off and file a perf issue.
2. Each flag that passes: one line in `default-flags.ts`, plus a `no-<flag>` opt-out test.

## Definition of done

Numbers in the log; `pnpm check` passes; each enabled flag listed in the M4 exit gate.
