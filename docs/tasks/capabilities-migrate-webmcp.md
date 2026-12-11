---
id: capabilities-migrate-webmcp
title: "Move the WebMCP and connect-panel tools into the registry"
milestone: sidekick
wave: 19
package: apps/web
owns:
  - apps/web/src/webmcp/**
  - apps/web/src/mcp-connect/**
depends_on: [capabilities-registry]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

Generate the 21 `arcward_*` WebMCP tools and the connect panel's lists from the registry, keeping current names as aliases (39 section 1).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

WebMCP registration and `WEBMCP_TOOL_NAMES` / `REMOTE_MCP_TOOL_NAMES` derived from `@arcward/capabilities`.

## Steps

1. Port each tool to `defineCapability`, same behaviour, existing tests kept green.
2. Delete the hand-kept name lists in `mcp-connect/model.ts`.
3. Fix the drift found in 39: `arcward_world_catalog` vs `arcward_get_world_catalog`, scout goals.

## Definition of done

All existing webmcp and mcp-connect tests pass unchanged in behaviour; one source of names.

## Out of scope

Moving WebMCP off the main-thread shadow sim (that is `web-sidekick-integration`).
