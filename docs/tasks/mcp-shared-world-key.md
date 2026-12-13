---
id: mcp-shared-world-key
title: "AI agents and players write to the same shared world"
milestone: M4
wave: 46
package: apps/collector
owns:
  - apps/collector/src/mcp/tools.ts              # ring key resolution for shared reads/writes only
  - apps/collector/src/mcp/world-session.ts      # runtime shared key and D1 hydrate key only
  - apps/web/src/shared-world/ring-spec-header.ts
depends_on: [collector-world-key-canonical]
critical_path: true
size: M
design: [22-multiplayer.md, 39-ai-sidekicks.md, 40-security-and-agent-threat-model.md]
---

## Goal

Issue #5937. The MCP tools (`place_cairn`, `place_echo_stone`, `submit_shared_edit`, the D1
hydrate) store and read under the ring **name** and build their spec without class atmosphere,
while players use `ringKey(app.spec)` with class atmosphere on (the default). Agents and players
therefore never see each other's shared things. Separately, `?flags=no-class-atmosphere`
changes a player's ring key and so their shared world.

## Steps

1. Tests first: a cairn placed through MCP for `delvor-furraszen` comes back from
   `GET /_/w/<the web client's key>/region/...`; an MCP read sees a player's cairn.
2. One function for a shared world's key from its address (ring name and world-shaping
   overrides, fixed options matching today's default), used by the web shared clients and the
   MCP alike. Keep today's default key so no live key changes.
3. MCP tools accept a canonical key or a name and always store under the shared key.

## Definition of done

Tests pass; `pnpm check` passes; the two-player check (`tools-two-player-smoke`) plus one MCP
agent see the same cairn on a preview.
