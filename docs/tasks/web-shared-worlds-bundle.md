---
id: web-shared-worlds-bundle
title: "Opening /w/ turns on everything shared: one bundle instead of four opt-in flags"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/flags/shared-worlds.ts            # new umbrella flag
  - apps/web/src/flags/shared-world-sync.ts
  - apps/web/src/flags/shared-edits.ts
  - apps/web/src/flags/explorer-avatars.ts
  - apps/web/src/flags/shared-directory.ts
  - apps/web/src/skeleton/default-flags.ts         # the shared-worlds line only
depends_on: [collector-world-key-canonical, web-shared-viewer-identity]
critical_path: true
size: M
design: [22-multiplayer.md, 65-client-first-layering-and-transport.md]
---

## Goal

Gap G4. A player on `/w/<ring>` gets shared cairns, markings, craft ghosts, digging,
building sync, echo stones and other explorers' avatars without any `?flags=`. `/r/` pages
stay exactly as they are: no extra bundle bytes, DOM or network (the existing #4765 stubs).

## Steps

1. Tests first: on a `/w/` address the umbrella turns on the four flags; on `/r/` none load
   and no `/_/w/` request is made; `?flags=no-shared-worlds` turns all four off on `/w/`.
2. Umbrella flag `shared-worlds` (`defaultEnabled: true`, applies only when the pathname is
   `/w/`), following the `living-ring` umbrella pattern in `default-flags.ts`.
3. Cold-boot bytes on `/` unchanged (record `pnpm bench` boot numbers before/after).

## Definition of done

Tests pass; `pnpm check` passes; preview `/w/` link shows the shared HUD pills with no flags
in the URL; `/` boot bytes and main-thread time within 1% of before.
