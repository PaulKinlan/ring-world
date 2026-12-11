---
id: web-field-notes-model
title: "Let the on-device model phrase the note, checked against the facts"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/field-notes/model/**
depends_on: [web-field-note-template]
critical_path: false
size: M
design: [49-field-notes-from-a-photo.md]
---

## Goal

Where Chrome's built-in model is on the device, the note is phrased by it from the facts and the photo, and any note that says something the facts do not support is replaced by the template note.

Idea W9 (Field notes from a photo). Flag-only (`?flags=field-notes`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The Prompt API with image input, through the session handling in `apps/web/src/builtin-ai` (and `web-sidekick-brain` once merged); `fieldNoteFacts`; `templateNote`.

## Produces

- `modelNote(facts, image): Promise<string | undefined>` with a fixed response shape and a 6 second limit.
- `supportedByFacts(note, facts)`: every feature, lineage and weather word in the note must appear in the facts; pure and tested.
- A small "written on your device" mark on model notes.

## Steps

1. Tests first with a fake model: an unsupported claim falls back; a timeout falls back; no model means no prompt and no download.
2. Build against the real API on a machine that has the model; record frame time while it runs.

## Definition of done

Tests pass; five real model notes next to their template notes are in the log, with frame time during generation.

## Out of scope

Downloading the model (choice FN1); any server model.
