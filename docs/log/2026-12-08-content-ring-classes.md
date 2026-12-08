# 2026-12-08: content-ring-classes (issue #14)

Tool: Claude Code, Claude Opus 5.5. Branch `claude/content-ring-classes-o4169b`.

## Done
- `packages/content`: one JSON file per ring class (5), star class (5), material (6) and
  M1 province style (6: redwold, stillwater pans, banded reach, needle sea, bloom downs,
  blue shelf, named after the concept stills). Loaded with `import.meta.glob`, sorted by
  id, exported as `ringClasses`, `starClasses`, `materials`, `provinceStyles`, plus
  `validate()`, `assertValid()`, `ringClass(id)`, `starClass(id)`, `material(key)`,
  `loadContent()` and `validateContent()` for other folders.
- JSON Schemas in `src/schemas/`, checked by a small in-package checker (no new
  dependency). Cross-file rules in `src/load.ts`.
- 18 tests: every file valid; ids match core's `RingClass` and `StarClass`; material ids
  pinned (water 0, sand 1, grass 2, rock 3, snow 4, foundation 5); reference sizes
  reproduce the 01 table (spin, period, area); light schemes follow 02; every star's
  warm zone fits the great ring radius range; a fixture folder adds a material with no
  code change; bad fixtures fail with the file and property named.
- Proposed decision `docs/decisions/2026-12-08-ring-class-ranges.md` for the numbers no
  design section set (ranges, draw weights, rim walls, sector sizes).

## Derived ranges (from the formulas in 01)

| Class | Spin | Rotation | Area |
| --- | --- | --- | --- |
| great | 243 to 2,970 km/s | 2.1 to 26 days | 98,500 to 22 million Earths |
| orbital | 63 to 226 km/s | 13.8 hours to 2.1 days | 20 to 590 Earths |
| tuned | 10.8 to 86 km/s | 2.5 to 19.7 hours | 1.9 to 246 Earths |
| small | 3.1 to 14.9 km/s | 38 minutes to 3 hours | 0.4% to 11% of Earth |
| bishop | 1.9 to 4.9 km/s | 22 to 56 minutes | 0.1% to 2% of Earth |

## Found
- 01's table gives the bishop ring's rotation as 34 minutes; the formula gives 33.4
  (1,000 km at 1 g). Spin 3.1 km/s is 3.13. Opened issue #50 rather than editing 01,
  which this task does not own.
- Orbital-lit small rings have days far shorter than 03's "4 hours to weeks"; noted in
  the proposed decision.
- `@types/node` is not in the package's types, so the concept-still check lists files
  with a lazy `import.meta.glob` instead of `fs`.

## Left
- Tile pool sizes are hints; `render-terrain` should replace them with measured values.
- Province styles carry only height amplitude, ridge weight, terrace step and palette
  offsets; the other landform operators in 15 come with `worldgen-terrain`.
