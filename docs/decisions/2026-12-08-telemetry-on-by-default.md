# Telemetry on by default, with a clear notice and an easy off switch

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice TP3 in `docs/design/32-telemetry-privacy.md`: telemetry on by default with a notice,
or off until the player opts in.

## Decision
Telemetry is on by default. The first start shows a short, plain notice, and it can be
turned off at any time in settings.

## Consequences
- The off switch stops `obs` reporting and leaves the `Reporting-Endpoints` header out for
  that player; Global Privacy Control counts as opting out (32).
- Telemetry carries no personal data (32 and 08).
- A legal check for the EU and UK is still needed before public launch.
