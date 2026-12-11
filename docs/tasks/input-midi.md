---
id: input-midi
title: "MIDI keyboards as an input source"
milestone: ideas
wave: 27
package: packages/input
owns:
  - packages/input/src/midi/**
depends_on: []
critical_path: false
size: S
design: [47-bring-your-own-hardware.md]
---

## Goal

Notes from any connected MIDI keyboard arrive as typed note events, with connect and disconnect handled.

Idea W7 (Bring your own hardware). Flag-only (`?flags=midi-instruments` or `?flags=flight-stick`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Web MIDI (`navigator.requestMIDIAccess`); the source pattern in `packages/input`.

## Produces

- `connectMidi()` returning `{ inputs, onNote(cb), close() }` with `{ note, velocity, on, at }`.
- A parser for raw MIDI bytes: pure, tested against recorded messages (note on, note off, running status, velocity 0 as off).

## Steps

1. Tests first on the parser.
2. The access wrapper with hot-plug.
3. A workbench page that lights a key per note.

## Definition of done

Tests pass; the workbench page was tried with a real or virtual MIDI device, noted in the log.

## Out of scope

Making sound (`web-midi-instruments`).
