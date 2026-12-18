---
id: capabilities-build-tools
title: "Build capabilities in the registry"
milestone: sidekick-build
wave: 58
package: packages/capabilities
owns:
  - packages/capabilities/src/build/**
depends_on: [contract-sidekick-build]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

WebMCP, remote MCP and the sidekick brain share the same build tools (39 §1).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`build.place_blueprint`, `build.describe`, `build.modify`, `build.save`, `build.from_library`, `build.layout_script`, with schemas, effects and tags for tool search.

## Steps

1. Schemas reject free text except the owner's own tags.
2. `build.describe` returns counts and kinds only.
3. Tool search finds them for words like tower, wall, bridge, taller.

## Definition of done

Registered and searchable; validation tests pass.

## Out of scope

Executing the effects (other tasks).
