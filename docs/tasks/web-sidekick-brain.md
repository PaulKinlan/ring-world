---
id: web-sidekick-brain
title: "On-device sidekick brain (Prompt API) replacing the Flight Copilot path"
milestone: sidekick
wave: 20
package: apps/web
owns:
  - apps/web/src/sidekick/brain/**
  - apps/web/src/builtin-ai/copilot.ts
depends_on: [capabilities-registry, web-sidekick-context-card, render-sidekick-capture]
critical_path: false
size: L
design: [39-ai-sidekicks.md]
---

## Goal

SK2 and SK7: one brain interface, on-device first. Native Prompt API tool calling (open loop) when available, `responseConstraint` JSON fallback otherwise, a picture with each plan (SK1), and the Flight Copilot folded in.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`SidekickBrain.plan(event, card, tools, image?) -> ToolCall[]`; `createOnDeviceBrain()` (main thread, lazy, one session reused); tools are only `find_tools`, `use_tool`, `sidekick_say` plus context packs.

## Steps

1. Re-check the Prompt API and tool-use status first; record it in the log.
2. Tests with a mocked `LanguageModel`: native tool-call loop, JSON fallback, invalid output rejected, image omitted when unsupported.
3. The allowed tools for a plan are fixed from the owner's command before the picture is read (39 section 9).
4. Metrics: `sidekick.plan.ms`, `sidekick.plan.tokens`, `sidekick.tool.calls`, `sidekick.tool.rejected`.

## Definition of done

Works in Chrome with the model; falls back cleanly without it; copilot uses the same path.

## Out of scope

Workers AI and ACP brains (later tasks).
