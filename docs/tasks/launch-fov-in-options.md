---
id: launch-fov-in-options
title: "Field of view slider in the default Options"
milestone: launch
wave: 31
package: apps/web
owns:
  - apps/web/src/options-drawer/fov-options.ts
  - apps/web/src/options-drawer/fov-options.browser.test.ts
  - apps/web/src/skeleton/wire.ts            # one attachOption call beside bindings-editor
depends_on: []
critical_path: false
size: S
design: [30-accessibility.md, 21-player-movement-and-camera.md]
---

## Goal

#4857 is closed, but its field of view slider (PR 5032) lives only in the unified
options drawer, which is off by default (`?flags=options-drawer`). A player on the
default page cannot change the field of view. Add a "Field of view" row to the
default Options dialog, the same way the bindings editor (`attachBindingsEditorOptions`)
and storage persistence (`attachStoragePersistenceOptions`) already attach there.

## Consumes

- `app.setFov(fovDeg)` and the saved `fovDeg` in `arcward.options.v1`
  (`apps/web/src/app.ts`, already registered in `SAVE_SPECS` as the options store).
- The Options dialog (`dialog.aw-opt-dialog`) observed by the other attachers.

## Produces

- `attachFovOptions({ app }): () => void` in `apps/web/src/options-drawer/fov-options.ts`.

## Steps

1. Tests first: the row appears once in the Options dialog, the slider is 50 to 110
   degrees in whole steps with a visible value and a reset to 80, changes call
   `app.setFov` and write `fovDeg` into `arcward.options.v1` without dropping other
   keys, and a value written by the options drawer is read back.
2. Build the row with DOM APIs only (no `innerHTML`), labelled for screen readers.
3. Attach it in `skeleton/wire.ts` beside the bindings editor (HUD pages only).

## Definition of done

- The row works on the default page with no flags; the options drawer still works.
- No new storage key (reuses `arcward.options.v1`).
- `pnpm check` passes (web typecheck, unit and browser tests).

## Out of scope

- Turning the options drawer on by default.
