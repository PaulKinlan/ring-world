---
id: render-compat-audit
title: "Audit the renderer against WebGPU compatibility mode"
milestone: ideas
wave: 27
package: packages/render
owns:
  - docs/perf/2026-12-compat-audit.md
  - packages/render/src/device/compat-audit.ts
  - packages/render/src/device/compat-audit.browser.test.ts
depends_on: []
critical_path: false
size: M
design: [50-reach-more-machines.md]
---

## Goal

A report that lists, pass by pass, what breaks when the renderer runs under compatibility limits, how big each fix is, and whether a compatibility level is worth building.

Idea W10 (Reach more machines). Flag-only (`?flags=compat-request`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The current compatibility mode restrictions from the WebGPU specification and Chrome's notes; the renderer's pass list.

## Produces

- A harness that creates the device from a compatibility adapter (without `core-features-and-limits`), builds every default-on pass and collects validation errors per pass.
- The report: restriction, passes affected, fix or workaround, size (S, M, L), and a suggested cut-down pass list for a compatibility level.
- A recommendation and, if it is "build it", draft task ids for a follow-up.

## Steps

1. Read the restrictions and write them at the top of the report with a link.
2. Run the harness; fill in the table.
3. Estimate frame cost of the cut-down list on the laptop reference.

## Definition of done

The report is merged and linked from design 50; the harness test runs in `pnpm check` only when `packages/render/src/device` changes.

## Out of scope

Fixing anything it finds.
