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

## Produces

`startAudio(ctx: AudioContext, view: SharedArrayBuffer | null): AudioHandle` (started on
the first user gesture by `app-shell`), `worklet/wind.ts` (filtered noise, no allocation
in `process`), underrun counter.

## Definition of done

Wind plays and changes with height and speed; zero underruns over 5 minutes with the
game running; off by default behind `?flags=audio` until Paul hears it.

## Out of scope

Everything else about sound (25).
