---
id: web-presence-default-visibility
title: "Default presence visibility in shared worlds"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/live-presence/client.ts
  - apps/web/src/live-presence/boot.ts             # the default and the pill wording only
depends_on: []
critical_path: false
size: S
design: [22-multiplayer.md, 40-security-and-agent-threat-model.md]
---

## Goal

Gap G6. Set the default from Paul's answer to
`docs/questions/2026-12-13-presence-default-visibility.md`. Paul chose option (a) on 2026-12-14 (decision `2026-12-13-shared-world-visible-by-default`): visible by
default on `/w/` (nameless figure or light), one click to hide, choice remembered in the save
registry. `/r/` stays network-silent.

## Steps

1. Wait for the answer. Tests first: a first visit to `/w/` sends `visibility: public` (or
   whatever was chosen); a remembered "hidden" wins; `/r/` opens no socket.
2. Register the remembered choice in the save registry (rule from `/save-registry`).

## Definition of done

Tests pass; `pnpm check` passes; two players on a preview see each other's pose frames
without pressing anything (option a).
