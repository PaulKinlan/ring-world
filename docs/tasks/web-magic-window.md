---
id: web-magic-window
title: "The \"Look around\" button, shared link option and flag"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/magic-window/**
depends_on: [input-device-orientation]
critical_path: false
size: S
design: [43-magic-window.md]
---

## Goal

With `?flags=magic-window` on a phone, one tap makes the view follow the phone; a second tap gives it back to the thumb.

Idea W2 (Magic window). Flag-only (`?flags=magic-window`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`createOrientationLook`; the phone layout in `apps/web/src/mobile`; the URL handling in `apps/web/src/url-sync.ts`.

## Produces

- A button in the phone layout, shown only when orientation events arrive.
- The permission call where the browser has one.
- `?look=window` on a link makes the button prominent on arrival and is kept out of the saved world address.
- Flag file `apps/web/src/flags/web-magic-window.ts` registering `magic-window`.

## Steps

1. Tests first: the button is absent on desktop; reduced motion keeps it off until asked; `?look=window` does not start anything by itself.
2. Wire up, then check on a phone through the preview URL.

## Definition of done

Tests pass; tried on a phone on the preview URL, with a short screen recording or screenshots in the log.

## Out of scope

Tilt to walk (choice MW2); VR (design 41).
