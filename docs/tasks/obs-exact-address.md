---
id: obs-exact-address
title: "Telemetry records carry the exact world link"
milestone: M1.5
wave: 6
package: packages/obs
owns:
  - packages/obs/**
  - docs/design/32-telemetry-privacy.md
depends_on: [obs-client, address]
critical_path: false
size: S
design: [32-telemetry-privacy.md]
---

## Goal

Carry out point 5 of decision `2026-12-08-obs-record-semantics` as Paul changed it:
the context address on every record is the exact shareable world link, so a report
opens in one click.

## Consumes

`formatAddress` from `address`; the hub and `seedAddress` in `obs`.

## Produces

- The context address is the canonical link text from `formatAddress` (ring name as
  typed, sector, exact position, heading, time).
- The hub no longer scrubs `/r/<name>` paths. Other scrubbing (query secrets, URLs in
  browser reports reduced to paths) stays.
- `seedAddress` removed or kept only as a helper nothing sends.
- Design 32 updated: P1 is answered by this decision.

## Definition of done

Tests show an error record carrying a link that `parseAddress` reads back to the same
place; the collector stores it unchanged; `pnpm logs errors` prints it.

## Out of scope

Changing consent or the telemetry notice.
