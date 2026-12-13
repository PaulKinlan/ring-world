---
id: collector-world-key-canonical
title: "One key per shared world: shared edits use the canonical ring key, server rejects names"
milestone: M4
wave: 46
package: apps/collector
owns:
  - apps/collector/src/routes/shared-edits.ts
  - apps/collector/src/shared-edits/**
  - apps/collector/src/lib/ring-circumference.ts
  - apps/collector/src/routes/echo-stones.ts        # circumference resolution only
  - apps/web/src/shared-world/ring-spec-header.ts
  - apps/web/src/echo-stones/{boot,remote}.ts       # header only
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

The collector also derives circumference with `ringSpecFromName(key)`, which is wrong for a
canonical key, and it cannot rebuild a spec from the key (the hash covers overrides and options).

## Design (as built in PR 5940)

- Writes send `x-arcward-ring-spec`: the canonical spec without its name, base64url.
- The collector re-hashes it and uses its circumference only when it reproduces the path key;
  cached per isolate. Missing `400 ring_spec_required`, mismatch `400 ring_spec_mismatch`.
  Name keys (no `:`) resolve from the name as before.
- Production shared tables were empty (2026-12-13), so no migration.
- MCP agents still use name keys: follow-up `mcp-shared-world-key` (#5937).

## Definition of done

Collector and web tests pass; `pnpm check` passes; two players on a preview `/w/` link read and
write edits under the same key as `region` and `echo-stones` requests (network panel).
