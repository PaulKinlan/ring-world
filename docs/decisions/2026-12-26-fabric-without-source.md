# Speak the Fabric protocol without publishing the source

- Status: proposed
- Date: 2026-12-26
- Decided by: Paul asked for Fabric support on Arcward; the approach is Claude Code's proposal,
  waiting for Paul.

## Context

Fabric lets other sites and agents read an app's source, propose changes and ask questions. Arcward's
repository is private, and published source cannot be taken back.

## Decision

- `/_fabric` reports `source`, `data` and `fork` as null. Suggestions are words only, and a patch is
  refused with a message saying why.
- A suggestion is private to its sender and Paul until Paul publishes it. Questions are always private.
- No network address, cookie or player id is stored. Limits use the existing rate limit bindings plus
  site-wide daily caps.
- Answers are written by a person in `/admin/fabric`, behind Cloudflare Access.

## Consequences

- An outside agent can describe a change but cannot test one against the code.
- Publishing source later adds a `source` route and needs Paul's explicit yes.
- There is no alert: new messages show up only when someone opens `/admin/fabric`.
