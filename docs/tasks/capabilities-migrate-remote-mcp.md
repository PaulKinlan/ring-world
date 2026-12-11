---
id: capabilities-migrate-remote-mcp
title: "Move the remote MCP tools into the registry"
milestone: sidekick
wave: 19
package: apps/collector
owns:
  - apps/collector/src/mcp/**
depends_on: [capabilities-registry]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

Generate the 20 remote `/mcp` tools from the registry, keeping current names as aliases (39 section 1).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`tools/list` and dispatch in `apps/collector/src/mcp/` driven by `@arcward/capabilities`.

## Steps

1. Port each tool; keep the existing MCP tests green.
2. Check `tools/mcp-explorer` still works against `pnpm dev`.

## Definition of done

Remote MCP tests pass; tool names unchanged for existing clients.

## Out of scope

Sidekick tools on remote MCP (they arrive with `web-sidekick-integration` and `collector-sidekick-do`).
