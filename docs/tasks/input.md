---
id: input
title: "Main-thread input capture (keyboard, mouse, gamepad)"
milestone: M1
wave: 1
package: packages/input
owns:
  - packages/input/**
depends_on: [core-contracts]
critical_path: false
size: S
design: [14-threads-and-workers.md, 05-architecture.md]
---

## Goal

Capture keyboard, mouse, gamepad and pointer lock on the main thread with almost no work per
event, and publish them into the `InputSnapshot` layout. The full input design (26) is
being written separately; this is the M1 minimum behind the same snapshot.

## Consumes

`layouts/input-snapshot.ts` from `core`.

## Produces

```ts
startInput(target: HTMLElement, buffer: SharedArrayBuffer | ArrayBuffer, opts: { bindings: Bindings; onPublish?: () => void }): InputHandle
InputHandle.setBindings(b: Bindings): void; InputHandle.stop(): void
InputHandle.pollGamepads(timeMs?: number): void   // runs itself on rAF while a pad is connected
defaultBindings: Bindings   // WASD/arrows move, Shift run, Space jump, F fly toggle, mouse wheel = fly speed, E survey, Esc release
```

Uses `pointerrawupdate` where available for low latency, accumulates look and wheel deltas into the
ever-increasing `lookAccum` and `wheelAccum` fields (never reset), uses `KeyboardEvent.code` so layouts do
not matter, and releases all buttons on `blur` and `visibilitychange`.

Gamepad (added by Paul's decision `2026-12-08-gamepad-in-m1`): standard mapping only;
left stick adds to the move axes, right stick adds to the look totals, buttons bind as
`Pad<n>` codes, d-pad up/down step fly speed. Polled on animation frames only while a pad
is connected. Fits the existing snapshot fields; no contract change.

## Steps

1. Browser tests with synthetic events: snapshot fields after key and mouse sequences;
   blur clears buttons; rebinding works.
2. Implement. A main-thread budget check: 1,000 events processed in under 2 ms.

## Definition of done

Tests pass; budget measured and logged.

## Out of scope

Touch, accessibility remapping UI, gamepad settings UI and button glyphs (26 and 30,
later tasks).
