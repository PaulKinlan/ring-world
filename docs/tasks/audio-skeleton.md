---
id: audio-skeleton
title: "AudioWorklet skeleton with wind"
milestone: M1
wave: 2
package: packages/audio
owns:
  - packages/audio/**
depends_on: [transport, obs-client]
critical_path: false
size: S
design: [14-threads-and-workers.md]
---

## Goal

Prove the sound path of 14 without designing the sound (25 is being written): an
`AudioWorklet` that synthesises wind whose strength follows the player's height and
speed read from shared memory, and reports underruns through `obs`.

## Consumes

`SnapshotReader` from `transport` (height and speed come from the sim snapshot; with no
shared memory the wind runs at a fixed strength); `obs` from `obs`. No message type is
needed: `app-shell` calls `startAudio` directly on the main thread, so there is no
contract change in `core`.

## Produces

`startAudio(ctx: AudioContext, view: SharedArrayBuffer | null): AudioHandle` (started on
the first user gesture by `app-shell`), `worklet/wind.ts` (filtered noise, no allocation
in `process`), underrun counter.

## Definition of done

Wind plays and changes with height and speed; zero underruns over 5 minutes with the
game running; off by default behind `?flags=audio` until Paul hears it.

## Out of scope

Everything else about sound (25).
