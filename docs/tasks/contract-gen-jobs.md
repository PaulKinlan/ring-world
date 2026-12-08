---
id: contract-gen-jobs
title: "Reshape worldgen job messages to fit the transport job envelope"
milestone: M1
wave: 2
package: packages/core
owns:
  - packages/core/src/messages.ts
  - packages/core/src/messages.test.ts
  - docs/plan/2026-12-08-implementation-plan.md   # the section 5 and 6 sketches only
depends_on: [core-contracts, transport]
critical_path: true
size: S
design: [14-threads-and-workers.md]
---

## Goal

Make the worldgen job types in `core` match what `@arcward/transport` actually sends,
before any wave 2 or 3 task builds on them. Transport's `JobPool` wraps each job in its
own envelope (`{ type: 'job', job, payload }`) and carries the job number, priority and
cancellation itself, so the `job` and `priority` fields in `GenRequest` and the `job`
field in `GenReply` are dead weight that two tasks would otherwise each interpret
their own way. This is a breaking contract change, done by the coordinating thread in
the window before wave 2 opens (decision `2026-12-08-rr6-m1-scope-and-contracts`).

## Consumes

`JobPool`, `serveJobs` and the job envelope from `@arcward/transport` (read its
README first); `TileData`, `OverviewData`, `TileKey`, `RingKey`, `RingSpec`.

## Produces

In `messages.ts`, replacing `GenRequest` and `GenReply`:

```ts
/** What render asks a worldgen worker for. Travels as the payload of a transport job. */
export type GenJob =
  | { kind: 'setRing'; spec: RingSpec }
  | { kind: 'genTile'; ringKey: RingKey; key: TileKey }
  | { kind: 'genOverview'; ringKey: RingKey; width: number; height: number; rows: [number, number] };
/** What comes back as the job's result. Failures and cancellation are transport's. */
export type GenResult =
  | { kind: 'ringSet'; ringKey: RingKey }
  | { kind: 'tile'; data: TileData }
  | { kind: 'overview'; data: OverviewData };
```

`MainToSim` keeps its `overviewDone` notice but without the `job` field. The message
type table behind `isMessage` loses `genTile`, `genOverview`, `cancel`, `tileDone`
and `jobFailed` as top-level types if nothing else uses them.

## Steps

1. Tests: a `GenJob` of each kind round-trips through a real `JobPool` and
   `serveJobs` pair in a test (dev dependency on transport is not allowed from layer
   0, so this test lives in `packages/transport` in the same window, as a second
   small PR); `isMessage` accepts every remaining type.
2. Change the types; type-check the whole workspace (`pnpm check:all`).
3. Update the sketches in plan sections 5 and 6 and the names used in
   `worldgen-terrain.md`, `worldgen-overview.md` and `render-terrain.md`.

## Definition of done

`pnpm check:all` passes for every package; the three task files name the new types.

## Out of scope

Plant jobs (`contract-plants`, M1.5); audio messages (a later contract task).
