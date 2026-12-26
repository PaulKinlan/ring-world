---
id: fabric-protocol
title: "Fabric protocol: discovery, suggestions and questions at /_fabric"
milestone: M4
wave: 37
package: apps/collector
owns:
  - apps/collector/src/fabric/**
  - apps/collector/src/routes/admin-fabric.ts
  - apps/collector/migrations/2026-12-26-fabric.sql
  - docs/ops/fabric.md
depends_on: []
critical_path: false
size: S
design: [40-security-and-agent-threat-model.md, 32-telemetry-privacy.md]
---

## Goal

Let a person or an agent without an account find out what Arcward is, suggest a change in words
and ask a question, using the [Fabric protocol](https://fabric.stevekrouse.com/protocol) (#7578).
Paul reads and answers in `/admin/fabric`.

## Consumes

- `apps/collector/src/lib/rate-limit.ts` (`checkDualRateLimit`) and the existing rate limit bindings.
- `apps/collector/src/routes/health.ts` (`resolveBuildMetadata`) for the version.

## Produces

- `handleFabric(request, env)` for `/_fabric`, `/_fabric/pull-requests` and `/_fabric/inbox`.
- `Link: </_fabric>; rel="fabric"` on HTML pages.
- `/admin/fabric` and `GET`/`POST /admin/api/fabric`.

## Steps

1. Migration and store. 2. Public routes and limits. 3. Admin page. 4. Privacy page, docs and tests.

## Definition of done

- No route returns source code or any other stored data.
- Both limits are consulted before D1 on every write route.
- Suggestions are private until published; questions can never be published.
- Threads are deleted 180 days after their last activity.
- `pnpm check` passes; work logged in `docs/log/2026-12-26-fabric-protocol.md`.

## Out of scope

- Publishing source, patches against files, `Reply-To` delivery, email alerts and automatic answers.
