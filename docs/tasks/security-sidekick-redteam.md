---
id: security-sidekick-redteam
title: "Red-team tests: other players cannot steer or read a sidekick"
milestone: sidekick
wave: 21
package: packages/testkit
owns:
  - packages/testkit/src/sidekick-redteam/**
depends_on: [web-sidekick-context-card, sim-ref-resolver, web-sidekick-brain]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

Paul's hard requirement (39 section 9) as a test suite the regular security audit runs.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Scripted hostile cairns, avatars, builds and edits around a sidekick; asserts nothing reaches the context card, tasks from non-owners are rejected, no unprompted social action happens, the capture hides others' content on `/w/`.

## Steps

1. Align with the threat model from the security audit thread.

## Definition of done

Suite passes and is listed in the audit checklist.

## Out of scope

Fixing findings (separate issues).
