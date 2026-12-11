---
id: app-save-registry
title: "One list of everything the game saves"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/save-registry/**
depends_on: []
critical_path: false
size: S
design: [48-keep-your-world.md]
---

## Goal

Every store the game writes is registered with a name, a version and functions to dump and restore it, and a test catches stores that are not registered.

Idea W8 (Keep your world). Flag-only (`?flags=world-file`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Every IndexedDB, private file system and local storage use in `apps/web/src` and `packages/*` (search for them; list what you find in the log).

## Produces

- `registerSave({ name, version, dump(), restore(data, mode), canMerge, validate(data) })` and `listSaves()`.
- Registrations for each existing store, added from this folder by calling each store's public functions, so no other task's files change. Where a store has no public way to read or write everything, open an issue for its owner and list it as missing.
- A test that opens the app, lists the browser's databases and fails on any that are not registered.

## Steps

1. Inventory first, in the log.
2. The registry and registrations.
3. The completeness test.

## Definition of done

Tests pass; the inventory table (store, owner, size after an hour of play, registered or missing) is in the log.

## Out of scope

The file format and the buttons.
