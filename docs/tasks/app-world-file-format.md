---
id: app-world-file-format
title: "The .arcward file: write, read, check"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/world-file/format/**
depends_on: [app-save-registry]
critical_path: false
size: M
design: [48-keep-your-world.md]
---

## Goal

Everything in the registry can be written to one compressed file and read back exactly, and a damaged or hostile file is refused without changing anything.

Idea W8 (Keep your world). Flag-only (`?flags=world-file`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`listSaves()`; `CompressionStream` and `DecompressionStream`.

## Produces

- `exportWorld({ rings? }): ReadableStream` and `importWorld(stream, { mode: 'replace' | 'merge' }): Promise<ImportReport>`.
- A written format description in `docs/design/48-keep-your-world.md` (append a "File format" section) with a version number.
- Limits: total size, per-section size, string lengths; all checked before any write. Import is all-or-nothing.

## Steps

1. Tests first: round trip equals the original; truncated, oversized, wrong-version and schema-breaking files are refused and leave storage untouched; a file from an older format version loads.
2. A small fuzz test over random byte flips.
3. Streaming export with progress.

## Definition of done

Tests pass, including the fuzz test; export of an hour-long save takes under 5 seconds on the laptop reference.

## Out of scope

Buttons and pickers (`web-world-file`).
