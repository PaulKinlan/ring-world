---
id: web-presence-default-visibility
title: "Default presence visibility in shared worlds"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/live-presence/client.ts
  - apps/web/src/live-presence/boot.ts # initial visibility, pill wording and explicit choice persistence only
  - apps/web/src/live-presence/live-presence.test.ts
  - apps/web/src/save-registry/stores.ts # live visibility entry only
  - apps/web/src/flags/live-presence.ts # visibility wording only
  - README.md # generated live-presence flag row only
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

1. Tests first: a first visit to `/w/` sends `visibility: public`; hiding via the pill
   starts the next visit in `stealth` before any public pose is sent. Going public again
   is remembered too. `/r/` opens no socket.
2. Persist explicit pill choices in a dedicated live visibility store registered in
   `SAVE_SPECS` (see `apps/web/src/save-registry/README.md`). Leave the sky-arch beacon
   `presence-prefs` and agent privacy rules unchanged.
3. Update the flag wording and run `pnpm --filter @arcward/web flags:doc`. Commit only
   the generated `live-presence` row in `README.md`.

## Definition of done

Tests pass; `pnpm check` passes; two players on a preview see each other's pose frames
without pressing anything (option a).
