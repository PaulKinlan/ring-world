# Feat: Unified Personal Exploration History Across Rings (#5983)

- **Issue:** #5983 (`web: unify personal exploration history across rings`)
- **Author:** `[antigravity gemini-4-hydrogen (render-post)]`
- **Branch:** `antigravity/feat-5983-unified-exploration-history`
- **Files owned:** strictly `apps/web/src/exploration-history/**` + this log (`0` edits to existing store modules or `app.ts` / `flag-hub` during parallel wave).

## Source Ownership Inventory (Read-Only Federation)

No second mutable copy of the journal is created; `readExplorationSnapshotFromBrowser` aggregates read-only snapshots lazily on panel open and subscribes to `storage` / `arcward:exploration-history-refresh` while open:

| Store / Owner | Area & Key | Facts Owned |
| --- | --- | --- |
| `apps/web/src/atlas-store` | IDB `arcward-atlas` (`rings`) | Survey entry count, visited sectors, `savedAtMs` |
| `apps/web/src/journal` | IDB `arcward-field-journal-v1` / OPFS | Discoveries, glyph observations, survey poses, preserved `author`, `pinned` |
| `apps/web/src/expedition-journal` | LS `arcward.journal.v1` | `worldName`, `generator`, `habitatClass`, walk/flight odometry, milestones, notes |
| `apps/web/src/fast-travel` | LS `arcward.fasttravel.v1` | Recent travel history & saved scenic bookmarks |
| `apps/web/src/ring-atlas` | LS `arcward.atlas.v1` | Ring atlas bookmarks, `/r/` private vs `/w/` shared context |
| `apps/web/src/waypoints` | LS `arcward.waypoints.v1:<ring>:<class>` | Personal dropped coordinate pins |
| `apps/web/src/field-guide` | LS `arcward.fieldguide.v1` | Naturalist & astrophysics discovery milestones |
| `apps/web/src/fauna` | LS `arcward.fauna.sightings.v1` | Per-ring discovered species indices |
| `apps/web/src/ring-codex` | LS `arcward.ring-codex.discoveries.v1` | Discovered curated landmarks & `worldS` |
| `apps/web/src/lore-decoder` | LS `arcward:lore-decoder:<ringKey>` | Inscription sighting counts, partial clues (`open-leads`), decoded concepts |
| `packages/ui/src/panels/share` | LS `arcward.vista-bookmarks.v1` | Canonical `/r/` & `/w/` saved vistas |
| `apps/web/src/ring-of-the-day` | IDB `arcward-day-postcards` (`days`) | Daily postcard metadata & on-demand thumbnail availability |
| `apps/web/src/gear` | LS `arcward.gear.v1.<ringKey>` | Deployed beacons, suit tier, reliable persisted `parkedVehicle` |
| `apps/web/src/system-space` | LS `arcward.universe.v1` | Discovered ring catalog & canonical ring addresses |
| Active session memory | `getCurrentSession()` | Active ring occupancy & live occupied `vehicle` (`status: 'current'`) |

## Example Unified Ring Record

```json
{
  "ringIdentityId": "canyon-rift-v1:000000000000000a:h1::private",
  "displayName": "Amber Hollow",
  "disambiguator": "Private (/r/) · Canyon Rift · seed 00000000",
  "generatorAvailable": true,
  "vehicle": {
    "kind": "flycycle",
    "status": "last-seen",
    "reliability": "reliable",
    "sectorCode": "tavu-mirel"
  },
  "counts": { "sites": 3, "species": 2, "photos": 1, "openLeads": 1, "total": 7 }
}
```

## Verification (Stage 1: Off-GPU Node Suite)

- Files added strictly inside `apps/web/src/exploration-history/`:
  - `types.ts`, `links.ts`, `sources.ts`, `sources-idb.ts`, `aggregator.ts`, `ingest-collections.ts`, `styles.ts`, `panel-render.ts`, `panel.ts`, `boot.ts`, `public-format.ts`, `public.ts`, `exploration-history.test.ts` (every non-test file `<= 580` LOC).
- Synthetic history scale check (`40` rings, `1,200` entries): aggregated & rendered cleanly in Node Vitest (`4/4` tests in `13 ms`).
- Off-GPU strict workspace check (`pnpm check --strict --browser=none`) run on latest committed SHA below.
