---
id: app-atlas-store
title: "Keep the atlas between visits"
milestone: M1.6
wave: 6
package: apps/web
owns:
  - apps/web/src/atlas-store/**
depends_on: [contract-explore, app-shell]
critical_path: false
size: S
design: [20-core-loop.md, 05-architecture.md, 32-telemetry-privacy.md]
---

## Goal

A ring you surveyed is still surveyed when you come back. The page saves each ring's
atlas in the browser and hands it to sim at start.

## Consumes

`AtlasSnapshot`, `ATLAS_VERSION`, the `atlas` and `loadAtlas` messages from
`contract-explore`; the app's boot sequence and sim link as merged.

## Produces

- `createAtlasStore(): { load(ringKey): Promise<AtlasSnapshot | null>; save(snapshot): void; rings(): Promise<Array<{ ringKey; entries: number; savedAtMs: number }>> }`
  over IndexedDB (one record per ring key, with `ATLAS_VERSION`). `save` is debounced to
  one write every 5 seconds and on `pagehide`.
- Boot: after `setRing`, the stored atlas for that ring key (or `null`) goes to sim as
  `loadAtlas`; every `atlas` message from sim is saved.
- A record with an unknown version, or one that fails a shape check, is left in place,
  not loaded, and reported with `obs` (`atlas.store.rejected`). Storage being unavailable
  (private windows, quota) never stops the game: the atlas just lasts for the visit.
- Nothing leaves the browser: the atlas is not sent to the collector.

## Steps

1. Tests first (browser test with a fresh database): save then load round trip; two rings
   keep separate atlases; a corrupt record is rejected and reported; a failing database
   still boots.
2. The store, then the boot wiring.
3. Flag `app-atlas-store`: turns saving and loading on.

## Definition of done

Tests pass; on the preview with `?flags=sim-atlas,app-atlas-store`, a discovery survives a
reload; no main-thread task over 50 ms from loading an atlas of 10,000 entries.

## Out of scope

Accounts, syncing between devices and shared worlds (22, M4); exporting an atlas.
