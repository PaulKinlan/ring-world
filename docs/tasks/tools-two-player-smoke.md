---
id: tools-two-player-smoke
title: "A repeatable two-player check for shared worlds"
milestone: M4
wave: 46
package: tools/bench
owns:
  - tools/bench/src/two-player/**                  # new
  - tools/bench/package.json                       # the script line only
depends_on: []
critical_path: false
size: S
design: [22-multiplayer.md]
---

## Goal

Gap G7. `pnpm --filter @arcward/tool-bench two-player <url>` opens two headless Chromium
players on a `/w/` link and reports: both joined the same shard; summary counts 2; after both
go public, pose frames flow both ways; the shared routes all use the same ring key; no request
carries `explorer-local`. Read-only against production; writes (place a cairn, dig, read it
back on the other player) only against a local `pnpm dev` or a preview with its own D1.

## Steps

1. Script with Playwright (already installed; no new dependency). Exit code non-zero on any
   failed check, JSON report on stdout.
2. Document in `docs/ops/` how to run it against a preview before merging a shared-world PR.

## Definition of done

Runs green against `pnpm dev` and read-only against arcward.app; report in the log.
