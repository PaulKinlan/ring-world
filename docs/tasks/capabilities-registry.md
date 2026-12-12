---
id: capabilities-registry
title: "One capability registry with tool search"
milestone: sidekick
wave: 18
package: packages/capabilities
owns:
  - packages/capabilities/**
depends_on: []
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

Every game capability is defined once and every agent surface is generated from it (39 sections 1 and 2). Ends the drift between the WebMCP list, the remote MCP list, the connect panel and the Flight Copilot.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

```ts
defineCapability({ name, summary, tags, input /* JSON Schema */, effect: 'read'|'self'|'sidekick'|'world-edit'|'social',
                   budget: { perMinute }, surfaces: ('sidekick'|'webmcp'|'remote-mcp')[], aliases?: string[], run });
validateArgs(cap, raw): { ok: true; args } | { ok: false; error }   // schema check + numeric clamps, own-property reads only
buildSearchIndex(caps): Uint8Array        // build-time keyword index (name, summary, tags) with interned schemas; ~74 KiB at 100 capabilities (measured in #5314)
findTools(index, query, limit<=5): CapabilitySummary[]
toWebMcpTools(caps), toRemoteMcpTools(caps), toPromptApiTools(caps)   // generated surface shapes
META_TOOLS: find_tools, use_tool, sidekick_say                         // the only tools a brain always sees
```

## Steps

1. Create the package with `pnpm new:package capabilities --layer 4` (tools/new-package); no third-party dependencies.
2. Tests first: schema rejection, clamping, prototype-pollution keys ignored, search ranks `flatten` above unrelated tools, generators keep names and aliases.
3. Log every search miss through `@arcward/obs` (`sidekick.search.miss`).

## Definition of done

Package builds with zero runtime deps; search under 0.2 ms for 100 capabilities; tests pass.

## Out of scope

Moving existing tools in (two migration tasks), any brain.
