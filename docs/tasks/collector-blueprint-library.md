---
id: collector-blueprint-library
title: "Sync your private blueprints to your account"
milestone: sidekick-build
wave: 59
package: apps/collector
owns:
  - apps/collector/src/blueprints/**
depends_on: [contract-sidekick-build]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Your library follows you to another device, still private.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Owner-only routes under `/_/blueprints` (list, get, put, delete) with server identity, D1 metadata and R2 files, size caps, per-owner quota.

## Steps

1. Every route checks the owner; tests for reading another owner's blueprint (refused).
2. Validate blueprints server side with the shared validator rules.

## Definition of done

Routes deployed behind the flag with tests.

## Out of scope

Sharing between players.
