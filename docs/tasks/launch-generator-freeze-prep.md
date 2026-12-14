---
id: launch-generator-freeze-prep
title: "Golden links and released generators, ready for the launch freeze"
milestone: launch
wave: 31
package: packages/address
owns:
  - packages/address/src/golden/**
  - tools/gen-release/**
  - docs/ops/generator-release.md
depends_on: []
critical_path: false
size: M
design: [07-world-addresses.md]
---

## Goal

At launch `GEN_VERSION = '1-dev'` (`packages/core/src/ids.ts`) becomes the first
release version, and every link made after that must keep opening the same place
forever (0008). Build what makes that freeze safe, so the launch day change is one
line plus a passing test.

## Steps

1. **Golden links**: a fixture of about 200 addresses covering every ring class,
   O'Neill ends and bands, sector names near the edges of their ranges, `?t=` times and
   coordinates. For each, record what must not change: the decoded address, the sector
   name round trip, the ring spec hash and a few worldgen samples (height, province id,
   water) at the address. A test compares them. Under `1-dev` the test is a snapshot
   that `pnpm gen-release snapshot` refreshes; once a release exists it is frozen.
2. **Released generators**: decide and document how an older released generator stays
   loadable after the code moves on (for example a `gen=N` parameter that routes to a
   frozen copy of the generator modules, or a rule that a released generator can only
   ever be extended behind a new version). Write it in `docs/ops/generator-release.md`
   as a proposed decision; ask Paul with a decision card if there is a real choice.
3. **Release script** `tools/gen-release`: bumps `GEN_VERSION`, freezes the golden
   fixture for it, and prints the checklist.
4. Sector names are never filtered (decision `2026-12-13-sector-names-never-filtered`),
   so the fixture can record today's names as they are.

## Definition of done

- Golden test runs in `pnpm check` and fails on any change to a recorded sample.
- Release procedure documented and dry-run once on a branch (not merged as a release).

## Out of scope

- Doing the actual freeze (launch day).
