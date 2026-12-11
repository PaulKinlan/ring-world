---
id: contract-ring-faults
title: "Faults and repairs as an optional input to the light function"
milestone: ideas
wave: 28
package: packages/core
owns:
  - packages/core/src/light.ts   # additive types only
  - packages/core/src/ring-faults.ts
  - packages/core/src/ring-faults.test.ts
depends_on: []
critical_path: false
size: S
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Types for a ring's faults and the set of repaired ones, accepted as an optional argument wherever light is evaluated. Absent means exactly today's behaviour.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The light contract in `packages/core/src/light.ts`.

## Produces

- `RingFault { id, kind: 'light-segment' | 'shadow-plate' | 'transit-line', span, workNeeded, site }`, `RepairSet` (a compact set of fault ids).
- An optional `repairs?: RepairSet` on the light evaluation inputs.

## Steps

1. Tests first: existing callers compile unchanged; an empty set equals absent.
2. Add the types. Label the pull request `contract`.

## Definition of done

`pnpm check --all` passes.

## Out of scope

Any behaviour.
