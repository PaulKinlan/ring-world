---
id: web-world-file
title: "Save to file and load from file in Options"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/world-file/ui/**
depends_on: [app-world-file-format]
critical_path: false
size: S
design: [48-keep-your-world.md]
---

## Goal

With `?flags=world-file`, Options has "Save my world to a file" and "Load a world file", with a clear replace-or-merge question and a report of what was loaded.

Idea W8 (Keep your world). Flag-only (`?flags=world-file`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`exportWorld`, `importWorld`; the file pickers, with download and file-input fallbacks; the Options drawer.

## Produces

- The two buttons, progress, the question and the report.
- Imported text from another person is marked as foreign in the stores that hold text.
- Flag file `apps/web/src/flags/web-world-file.ts` registering `world-file`.

## Steps

1. Tests first: cancel changes nothing; replace asks for confirmation; the fallbacks work with the pickers removed.
2. Build and check on the preview URL: export, clear site data, import, and find the world as it was.

## Definition of done

Tests pass; the export, clear, import walk-through is recorded in the log.

## Out of scope

Automatic backups (choice KW2); persistent storage (#4858).
