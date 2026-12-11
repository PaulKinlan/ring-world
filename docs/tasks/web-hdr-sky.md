---
id: web-hdr-sky
title: "Detect an HDR screen, add the setting and the flag, keep captures standard"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/hdr-sky/**
depends_on: [render-hdr-output, render-hdr-tonemap]
critical_path: false
size: S
design: [42-hdr-sky.md]
---

## Goal

With `?flags=hdr-sky`, a player on an HDR screen gets the HDR sky at Medium quality and above, can turn it off or change its strength in Options, and every photo, postcard and clip still comes out standard.

Idea W1 (HDR sky). Flag-only (`?flags=hdr-sky`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`outputRange` on the render settings message; `setOutputRange`; the Options drawer (`apps/web/src/options-drawer`); the capture paths in `apps/web/src/photo-mode`, `postcard` and `clip-capture`.

## Produces

- `watchDynamicRange(cb)`: `matchMedia('(dynamic-range: high)')` with a change listener.
- Options row "HDR sky": Auto, Off, and a strength slider (1 to 4, default 2.5). Stored with the other settings.
- Flag file `apps/web/src/flags/web-hdr-sky.ts` registering the flag name `hdr-sky`.
- Captures request the standard picture for the captured frame.
- A count of sessions on HDR-capable screens (`web.hdr.capable`).

## Steps

1. Tests first: the setting round-trips; Off wins over Auto; Low quality is always standard; a capture during HDR returns the same bytes as with the flag off.
2. Wire detection to the worker.
3. The Options row and the flag.
4. Write the by-eye checklist for Paul into the log, with links to the workbench page and three in-game places and times.

## Definition of done

Tests pass; the flag works on the preview URL on a standard screen with no visible change; the checklist is in the log and on the issue for Paul to run on an HDR screen.

## Out of scope

Turning it on by default (choice H1, after Paul has looked).
