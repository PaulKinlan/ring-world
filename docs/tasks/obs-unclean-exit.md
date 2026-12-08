---
id: obs-unclean-exit
title: "Report a tab that ended without a clean exit"
milestone: M1.5
wave: 6
package: packages/obs
owns:
  - packages/obs/src/unclean-exit/**
depends_on: [obs-client]
critical_path: false
size: S
design: [08-performance-and-observability.md]
---

## Goal

Local dev runs on plain HTTP (decision `2026-12-08-local-dev-over-http`), where Chrome
does not deliver crash reports. Catch whole-tab crashes anyway, through the normal
record path, by noticing on the next load that the last session never said goodbye.

## Produces

`watchUncleanExit(hub)`: while the page runs it keeps a small "still running" marker in
`localStorage` (session id, last address, last heartbeat time, last memory figures),
refreshed at most once a second and cleared on `pagehide`. On start-up, a marker left
behind becomes one `event` record named `session.unclean-exit` with those fields.

## Definition of done

A browser test kills a page (Playwright `page.crash` or closing the context without
`pagehide`), reopens it, and finds the record. A normal reload or tab close produces no
record. The heartbeat costs under 0.05 ms per second.

## Out of scope

Endpoint crash reports (already handled through `Reporting-Endpoints` on previews and
production).
