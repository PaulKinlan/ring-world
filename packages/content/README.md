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
