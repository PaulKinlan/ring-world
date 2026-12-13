# Before Arcward’s public launch

When launch is planned, split the unchecked work from [#4856](https://github.com/PaulKinlan/ring-world/issues/4856)
into [task specs](../tasks/README.md) and linked issues. Check an item only when
there is evidence beside it (a decision, test result or published page). Deploying
a development build does not freeze its links.

## Before freezing names and links

- [ ] Search trademark registers for **Arcward** and record the result. Choosing
  the name did not clear it ([D9](../design/06-open-decisions.md#d9-name-decided)).
- [ ] With real sector sizes from `ringspec`, record Paul’s decision on whether to
  filter rude words in generated sector names. If filtering, test the final mapping
  before freezing it. Changing it later could move a link’s destination
  ([why this comes first](../decisions/2026-12-08-rude-sector-names-before-release.md)).
- [ ] At launch, replace [`GEN_VERSION = '1-dev'`](../decisions/2026-12-08-generator-version-dev.md)
  with the first release version. Freeze sector encoding and name hashing. Keep
  every released generator loadable and test that saved `gen=N` links still open
  the same places after an upgrade ([0008](../decisions/0008-shareable-world-urls.md),
  [world addresses](../design/07-world-addresses.md)).

## Before opening to players

- [ ] Review CSP, Trusted Types and the rest of Permissions-Policy. Record what
  will be enforced and test the deployed headers and game under that policy.
  `compute-pressure=(self)` already ships ([Chrome capabilities](../design/38-chrome-capabilities.md)).
- [ ] Verify stable author identity for shared edits. With two players in one
  [public world](../design/22-multiplayer.md), check that a moderator can trace
  and roll back one player’s edits without removing the other’s.
- [ ] Exercise player reporting end to end: report a name or build, locate it as
  a moderator, review it and verify removal in another client. Rate limits and
  admin rollback alone do not give players a way to report abuse.
- [ ] Publish and link privacy and terms pages from the game. Check them against
  [telemetry and its controls](../design/32-telemetry-privacy.md), shared edit
  attribution, player-made content and moderation.

## Record outstanding design choices

For each ID from the [gap audit](../reviews/2026-12-11-gap-audit-and-ideas.md),
link the [decision record](../decisions/) or write one if missing. Use documented
recommendations as working defaults, not as evidence of Paul’s acceptance.

- [ ] [Caves](../design/16-caves-and-underground.md): C1, C2, C3, C4.
- [ ] [Discovery names](../design/20-core-loop.md): CL2.
- [ ] [Movement](../design/21-player-movement-and-camera.md): MV3, MV4.
- [ ] [Multiplayer](../design/22-multiplayer.md): MP3, MP4.
- [ ] [Streaming](../design/24-streaming-and-lod.md): SL1, SL2.
- [ ] [Audio](../design/25-audio.md): A1, A2, A3.
- [ ] [Survival](../design/27-survival.md): S1, S2, S3, S4, S5.
- [ ] [Lore](../design/28-lore-and-discovery.md): LO2, LO3.
- [ ] [Leaving the ring](../design/29-leaving-the-ring.md): LR1, LR2, LR3.
- [ ] [Accessibility](../design/30-accessibility.md): AC1.
- [ ] [Shared-link hints](../design/31-onboarding.md): O3.
