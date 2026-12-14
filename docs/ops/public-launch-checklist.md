# Before Arcward’s public launch

When launch is planned, split the unchecked work from [#4856](https://github.com/PaulKinlan/ring-world/issues/4856)
into [task specs](../tasks/README.md) and linked issues. Check an item only when
there is evidence beside it (a decision, test result or published page). Deploying
a development build does not freeze its links.

## Before freezing names and links

- [ ] Search trademark registers for **Arcward** and record the result. Choosing
  the name did not clear it ([D9](../design/06-open-decisions.md#d9-name-decided)).
  A preliminary web search on 2026-12-13 found no registered mark and no game by that
  name, only unrelated uses ([notes](../reviews/2026-12-13-arcward-name-search.md)).
  A real register search (USPTO, UKIPO, EUIPO, WIPO) is still owed.
- [x] Record Paul’s decision on whether to filter rude words in generated sector
  names ([why this comes first](../decisions/2026-12-08-rude-sector-names-before-release.md)).
  Decided: never filter ([decision](../decisions/2026-12-13-sector-names-never-filtered.md)).
- [ ] At launch, replace [`GEN_VERSION = '1-dev'`](../decisions/2026-12-08-generator-version-dev.md)
  with the first release version. Freeze sector encoding and name hashing. Keep
  every released generator loadable and test that saved `gen=N` links still open
  the same places after an upgrade ([0008](../decisions/0008-shareable-world-urls.md),
  [world addresses](../design/07-world-addresses.md)). Preparation:
  [launch-generator-freeze-prep](../tasks/launch-generator-freeze-prep.md).

## Before opening to players

- [ ] Review CSP, Trusted Types and the rest of Permissions-Policy. Record what
  will be enforced and test the deployed headers and game under that policy.
  `compute-pressure=(self)` already ships ([Chrome capabilities](../design/38-chrome-capabilities.md)),
  and a CSP is already enforced in production. Task:
  [launch-security-headers](../tasks/launch-security-headers.md).
- [ ] Verify stable author identity for shared edits. Server-issued identity is
  built (#4859, PR 5568); the two-player check is part of
  [launch-player-reports](../tasks/launch-player-reports.md). With two players in one
  [public world](../design/22-multiplayer.md), check that a moderator can trace
  and roll back one player’s edits without removing the other’s.
- [ ] Exercise player reporting end to end: report a name or build, locate it as
  a moderator, review it and verify removal in another client. Rate limits and
  admin rollback alone do not give players a way to report abuse. Task:
  [launch-player-reports](../tasks/launch-player-reports.md).
- [ ] Publish and link privacy and terms pages from the game. Check them against
  [telemetry and its controls](../design/32-telemetry-privacy.md), shared edit
  attribution, player-made content and moderation. Task:
  [launch-privacy-and-terms](../tasks/launch-privacy-and-terms.md).

## Record outstanding design choices

- [x] Paul accepted the documented recommendation for every open choice below on
  2026-12-13 (one card). Each has its own record named
  `docs/decisions/2026-12-13-<id>-*.md`: caves C1 to C4, CL2, MV3, MV4, MP3, MP4,
  SL1, SL2, A1 to A3, S1 to S5, LO2, LO3, LR1 to LR3, AC1 and O3. C2 and C3 had no
  written recommendation; their records follow design 16's table and D11.

## Accessibility found at launch review

- [ ] The field of view slider (#4857) is only in the off-by-default options drawer.
  Task: [launch-fov-in-options](../tasks/launch-fov-in-options.md).
