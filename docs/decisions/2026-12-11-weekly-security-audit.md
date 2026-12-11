# Weekly security audit

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (decision card)

## Context

Arcward is multiplayer with AI agents, and Paul wants regular security audits. Options
offered: weekly deep plus a daily quick check (recommended), weekly deep only, twice a
week, every two weeks.

## Decision

One deep security audit a week, Wednesdays 07:23 UTC, run by a scheduled Claude session
following `docs/ops/security-audit.md`.

## Consequences

New endpoints can be live for up to a week before the audit reads them; agents adding
public routes or MCP tools should check them against design section 40 themselves.
