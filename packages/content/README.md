# @arcward/content

Game content as data. One JSON file per thing, found by folder scan: adding a file adds
it to the game, with no list to edit.

| Folder | Schema | One file per |
| --- | --- | --- |
| `src/ring-classes/` | `src/schemas/ring-class.schema.json` | ring class (01, 02) |
| `src/star-classes/` | `src/schemas/star-class.schema.json` | star class (03) |
| `src/materials/` | `src/schemas/material.schema.json` | terrain material; `id` is stored in tiles, never change it |
| `src/province-styles/` | `src/schemas/province-style.schema.json` | M1 province style (15) |

The sets are open (decision `2026-12-08-open-ring-classes`): a new ring class, star
class, material or province style is a new file, with no code change anywhere. Code
must not switch on class names; what a class does comes from its data (for example
`starInside` decides which day and night schemes a ring class may use).

Each file names its schema in `$schema`, so editors check it as you type. The file name
must match the record's `id` (materials: `key`).

`pnpm test content` checks every file against its schema and the cross-file rules:
unique ids, ranges in order, reference sizes that reproduce the table in
`docs/design/01-physics-and-scale.md`, rim walls tall enough to hold air at the class's
lowest gravity, light schemes allowed by `docs/design/02-star-and-day-night.md`, and
star distances and discs that follow from luminosity and radius. A bad file fails with
its path and the property at fault.

The schema checker (`src/schema-check.ts`) implements only the JSON Schema keywords the
schemas use, and throws if a schema uses any other, so a rule can never pass unchecked.

## Plant species

Prototype tree and ground-cover species live in `src/life/plant-species/*.json` (schema:
`src/schemas/plant-species.json`) and are exposed through `plantSpecies()` (sorted by ASCII
`id`) and `plantSpeciesFor(provinceStyleId)` (indices into `plantSpecies()`).

### Adding a species

Create one new JSON file at `src/life/plant-species/<id>.json` with `"$schema": "../../schemas/plant-species.json"`
and `"id": "<id>"` matching the file name. Nothing else needs to be edited: folder scan picks
it up automatically and `pnpm test content` validates it against the schema and cross-file rules.

### Fields

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | Kebab-case identifier matching `<id>.json`. |
| `name` | `string` (optional) | Human-readable display name for workbenches. |
| `kind` | `"tree" \| "groundcover"` | Trees are placed by worldgen and require `shape`; ground cover is drawn on the GPU and omits `shape`. |
| `provinceStyles` | `string[]` | Non-empty list of province style ids from `src/province-styles/`. |
| `materials` | `string[]` | Non-empty list of material keys from `src/materials/` where this species can root. |
| `slopeMaxDeg` | `number` (`0..90`) | Maximum terrain slope in degrees. |
| `altitudeM` | `[min, max]` | Elevation band above province datum, metres (`min <= max`). |
| `waterAffinity` | `number` (`-1..1`) | Moisture preference: `-1` arid, `0` neutral, `+1` shoreline/wet. |
| `densityPerHa` | `number` (`> 0`) | Target individuals per hectare (`10,000 m²`) in ideal habitat. |
| `clumping` | `number` (`0..1`) | Spatial clustering: `0` uniform scatter, `1` tight clumps. |
| `heightM` | `[min, max]` | Mature height range in metres (`0 < min <= max`). |
| `barkColour` | `[r, g, b]` | Linear RGB (`0..1`) albedo of bark (or lower stem for ground cover). |
| `leafColours` | `[[r, g, b], [r, g, b]]` | Two linear RGB (`0..1`) foliage colours; per-instance tint runs between them. |
| `shape` | `object` (trees only) | Branching and crown parameters (see below). |

### Tree `shape` fields (`kind: "tree"` only)

| Field | Type | Description |
| --- | --- | --- |
| `trunkTaper` | `number` (`0..1`) | Radius multiplier from branch base to tip. |
| `branchAngleDeg` | `[min, max]` (`0..90`) | Child branch angle from parent axis, degrees (`min <= max`). |
| `branchesPerNode` | `[min, max]` (integers `>= 1`) | Child branches spawned per node (`min <= max`). |
| `lengthRatio` | `number` (`0 < r < 1`) | Child branch length relative to parent branch length. |
| `levels` | `integer` (`2..4`) | Recursive branching depth. |
| `gravitropism` | `number` (`-1..1`) | Vertical bend bias: negative droops, positive reaches upward. |
| `crown` | `"round" \| "cone" \| "umbrella" \| "column" \| "weeping"` | Crown silhouette envelope. |
| `leaf` | `"card" \| "needle" \| "frond"` | Foliage primitive placed on the outer two branch levels. |
| `leafSizeM` | `number` (`> 0`) | Characteristic leaf card, needle cluster or frond size, metres. |
| `leafDensity` | `number` (`0..1`) | Relative foliage density along the outer two levels. |
