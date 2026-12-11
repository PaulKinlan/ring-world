---
id: web-sidekick-integration
title: "Wire sidekicks together behind ?flags=sidekick"
milestone: sidekick
wave: 21
package: apps/web
owns:
  - apps/web/src/sidekick/boot.ts
  - apps/web/src/sidekick/index.ts
  - apps/web/src/flags/sidekick.ts
depends_on: [sim-sidekick-entity, sim-sidekick-terraform, sim-ref-resolver, web-sidekick-brain, web-sidekick-commands, web-sidekick-voice, web-sidekick-hud, render-sidekick-drone]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

One flag turns on the whole sidekick: voice or text to resolver to brain to sim, with the drone drawn and the panel shown. Also adds the sidekick capabilities to WebMCP and remote MCP so external agents can drive it (SK6 MCP first).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`?flags=sidekick`, lazy, 0 bytes on the bare page; sidekick capabilities registered (`sidekick.follow`, `terrain.flatten`, ...).

## Steps

1. End-to-end browser test with a mocked brain: 'flatten this area' produces a terraform task and dig ops.
2. Look at it on the preview URL; screenshots in the PR.

## Definition of done

Works on the preview behind the flag.

## Out of scope

Moving WebMCP and agent-explorer off their main-thread shadow sims (follow-up issue).
