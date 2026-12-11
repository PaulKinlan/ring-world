---
id: contract-hdr-output
title: "Optional output range on the render settings message, and the hdrHeadroom dial"
milestone: ideas
wave: 27
package: packages/core
owns:
  - packages/core/src/quality.ts
  - packages/core/src/messages.ts   # one optional field only
  - packages/core/src/frame-uniforms.ts   # one dial only
depends_on: []
critical_path: false
size: S
design: [42-hdr-sky.md]
---

## Goal

Give the page a way to tell the render worker that the screen can show high dynamic range, and give the tone map a named headroom dial. Additive only: every existing message and layout keeps working unchanged.

Idea W1 (HDR sky). Flag-only (`?flags=hdr-sky`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The existing render settings message and art dial layout in `packages/core/src/messages.ts`, `quality.ts` and `frame-uniforms.ts`, as merged. Read them first and follow their naming.

## Produces

- `OutputRange = 'standard' | 'extended'` and an optional `outputRange?: OutputRange` on the message that already carries render settings to the worker (absent means `standard`).
- An `hdrHeadroom` art dial (default 1, meaning off) placed so that no existing uniform offset moves; if the layout has no spare slot, add it to the tone map's own params instead and say so in the log.

## Steps

1. Tests first: old messages still validate; absent field reads as `standard`; layout offsets of every existing uniform are unchanged.
2. Add the type, the field and the dial.
3. Label the pull request `contract`; it is strictly additive.

## Definition of done

Tests pass; `pnpm check --all` type-checks the whole workspace against the new types; nothing reads the field yet.

## Out of scope

Any behaviour (`render-hdr-output`, `render-hdr-tonemap`, `web-hdr-sky`).
