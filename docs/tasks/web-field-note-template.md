---
id: web-field-note-template
title: "A field note from templates, no model needed"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/field-notes/template/**
depends_on: [sim-field-note-facts]
critical_path: false
size: S
design: [49-field-notes-from-a-photo.md]
---

## Goal

With `?flags=field-notes`, every photo gets a two or three sentence note written from the facts by templates, saved with the photo.

Idea W9 (Field notes from a photo). Flag-only (`?flags=field-notes`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`fieldNoteFacts`; the photo and journal save paths in `apps/web/src/photo-mode` and `journal`.

## Produces

- `templateNote(facts, seed): string`: varied sentence shapes chosen by seed, tested for grammar across the fact combinations.
- The note shown under the photo, saved in the journal entry and offered on the postcard.
- Flag file `apps/web/src/flags/web-field-note-template.ts` registering `field-notes`.

## Steps

1. Tests first: every combination of present and absent facts gives a complete sentence; the same photo gives the same note.
2. Build and check on the preview URL.

## Definition of done

Tests pass; ten photos with their notes are in the log.

## Out of scope

The on-device model.
