---
id: web-midi-instruments
title: "Play echo stones from a MIDI keyboard"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/midi-instruments/**
depends_on: [input-midi]
critical_path: false
size: S
design: [47-bring-your-own-hardware.md]
---

## Goal

With `?flags=midi-instruments`, a connected keyboard plays the echo stone voice in the ring's scale, nearest stones lighting as they sound.

Idea W7 (Bring your own hardware). Flag-only (`?flags=midi-instruments` or `?flags=flight-stick`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`connectMidi`; the echo stone tone and scale functions in `packages/sim/src/echo-stones` and the audio bridge in `apps/web/src/echo-stones`.

## Produces

- `noteToStoneTone(note, scale)`: pure, tested.
- A "Connect a keyboard" button in the echo stones panel; permission asked on press only.
- Flag file `apps/web/src/flags/web-midi-instruments.ts` registering `midi-instruments`.

## Steps

1. Tests first: every MIDI note maps to a tone in the scale; no permission request without a press.
2. Wire to audio; check latency (target under 30 ms from key to sound).

## Definition of done

Tests pass; tried on the preview URL with a real or virtual keyboard.

## Out of scope

Recording and sharing tunes.
