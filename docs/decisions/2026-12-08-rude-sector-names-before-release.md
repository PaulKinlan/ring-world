# Rude-word filtering of sector names is decided before release

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (choice card in the address thread)

## Context
Sector names built from the syllable table (`2026-12-08-sector-word-encoding`) sometimes
contain rude words across syllable boundaries, about 1 name in 4,000. The question was
whether to filter them now, never, or later
(`docs/questions/2026-12-08-rude-sector-names.md`).

## Decision
Nothing changes for now. Whether to add a deny-list is decided while preparing the public
release, before sector names are frozen.

## Consequences
- The release checklist must include this decision, with the real sector sizes from
  `ringspec` known, since adding a filter after release would break links (0008).
- Links made before release may change if a filter is added.
