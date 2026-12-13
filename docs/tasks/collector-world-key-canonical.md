---
id: collector-world-key-canonical
title: "One key per shared world: shared edits use the canonical ring key, server rejects names"
milestone: M4
wave: 46
package: apps/collector
owns:
  - apps/collector/src/routes/shared-edits.ts
  - apps/collector/src/shared-edits/**
  - apps/collector/migrations/2026-12-13-shared-edits-canonical-key.sql
  - apps/web/src/shared-edits/boot.ts          # the ringKey line only
depends_on: []
critical_path: true
size: S
design: [22-multiplayer.md, 40-security-and-agent-threat-model.md]
---

## Goal

Every shared route stores a ring under the same key. Today shared digging and building use the
ring's display name (`/_/w/delvor-furraszen/edits/...`) while ops, regions, echo stones and
presence use the canonical `ringKey(spec)` (`1-dev:<hash>:<hash>`). Gap G1 in
`docs/reviews/2026-12-13-m4-shared-worlds-gap-audit.md`.

## Steps

1. Tests first: the web shared-edits client sends `ringKey(spec)`; the edits routes accept a
   canonical key and refuse a bare display name with `400 { code: "ring_key_not_canonical" }`
   (or resolve it to the canonical key when the name is a registered generator name, if that
   is what the other routes do; match them).
2. `apps/web/src/shared-edits/boot.ts`: use `ringKey(app.spec)` from `@arcward/ringspec`, as
   `apps/web/src/shared-world/boot.ts` does.
3. Migration: rewrite existing `shared_edit_ops` and `shared_chunk_snapshots` rows whose
   `ring_key` is a name to the canonical key, where the name resolves. Record the row counts
   before and after (read-only D1 query through the Cloudflare connector) in the log.

## Definition of done

Collector and web tests pass; `pnpm check` passes; two players on a preview `/w/` link read and
write edits under the same key as `region` and `echo-stones` requests (network panel).
