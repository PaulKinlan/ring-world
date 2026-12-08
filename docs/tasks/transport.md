---
id: transport
title: "Typed ports, job pool and shared snapshots"
milestone: M1
wave: 1
package: packages/transport
owns:
  - packages/transport/**
depends_on: [core-contracts]
critical_path: true
size: M
design: [14-threads-and-workers.md]
---

## Goal

The one small layer every thread uses to talk (14 "How threads talk"): game code sends
typed messages and reads snapshots without knowing whether a port, a transfer or
shared memory carried them. Later the same interface carries the sim over a WebSocket.

## Consumes

`messages.ts`, `layouts/*` from `core`.

## Produces

```ts
class Channel<In extends { type: string }, Out extends { type: string }> {
  constructor(port: MessagePort | Worker | DedicatedWorkerGlobalScope);
  send(msg: Out, transfer?: Transferable[]): void;
  on<T extends In['type']>(type: T, fn: (msg: Extract<In, { type: T }>) => void): () => void;
  request<R>(msg: Out, transfer?: Transferable[], opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<R>;  // id-matched reply
}
class JobPool<Job, Result> {                // used by render for worldgen
  constructor(ports: MessagePort[], opts: { maxInFlightPerWorker: number });
  submit(job: Job, priority: number, transfer?: Transferable[]): { id: number; result: Promise<Result> };
  reprioritise(id: number, priority: number): void;
  cancel(id: number): void;                // drops queued jobs; tells the worker to skip if not started
  stats(): { queued: number; inFlight: number; done: number; cancelled: number };
}
serveJobs<Job, Result>(port: MessagePort, handler: (job: Job) => { result: Result; transfer: Transferable[] }): void;
class SnapshotWriter / SnapshotReader       // seqlock over SharedArrayBuffer when crossOriginIsolated,
                                           // otherwise post-a-copy over a port each write; same API either way
createSnapshotBuffer(bytes: number): { shared: boolean; buffer: SharedArrayBuffer | ArrayBuffer }
```

Every message is checked for `v === 1` and a known `type` in development builds
(stripped in production by a `import.meta.env.DEV` guard).

## Steps

1. Tests (Vitest browser project, real workers): request/response with ids; timeouts;
   cancellation; priority order; transfers leave the sender's buffer detached; snapshot
   reader never sees a torn write under a stress test (writer in a worker at full speed,
   reader checks a checksum field); copy fallback passes the same suite with
   `crossOriginIsolated` false.
2. Implement. No allocation per `send` beyond the message itself; the pool's queue is a
   binary heap.
3. Bench: round trip latency main↔worker, and 1,000 queued jobs scheduling overhead.

## Definition of done

Tests pass in Chromium, isolated and not isolated; bench in log; `AGENTS.md` explains
the one-writer rule.

## Out of scope

Deciding which threads exist (`app-shell`), WebSocket transport (multiplayer, later).
