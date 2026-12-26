---
id: fabric-protocol
title: "Fabric protocol: discovery, suggestions and questions at /_fabric"
milestone: M4
wave: 37
package: apps/collector
owns:
  - apps/collector/src/fabric/**
  - apps/collector/src/routes/admin-fabric.ts
  - apps/collector/scripts/fabric-source.mjs
  - apps/collector/scripts/fabric-source.d.mts
  - apps/collector/migrations/2026-12-26-fabric.sql
  - apps/collector/migrations/2026-12-26-fabric_changes.sql
  - docs/ops/fabric.md
depends_on: []
critical_path: false
size: S
design: [40-security-and-agent-threat-model.md, 32-telemetry-privacy.md]
---

## Goal

Let a person or an agent without an account read and copy Arcward's source, suggest a change and
ask a question, using the [Fabric protocol](https://fabric.stevekrouse.com/protocol) (#7578).
Paul reads and answers in `/admin/fabric`.

## Consumes

- `apps/collector/src/lib/rate-limit.ts` (`checkDualRateLimit`) and the existing rate limit bindings.
- `apps/collector/src/routes/health.ts` (`resolveBuildMetadata`) for the version.

## Produces

- `handleFabric(request, env)` for `/_fabric` and its `source`, `fork`, `pull-requests` and `inbox`.
- `writeFabricSource(root, distDir, version)`, called by `build-for-deploy.mjs`.
- `Link: </_fabric>; rel="fabric"` on HTML pages.
- `/admin/fabric` and `GET`/`POST /admin/api/fabric`.

## Steps

1. Migration and store. 2. Public routes and limits. 3. Admin page. 4. Privacy page, docs and tests.

## Definition of done

- Source comes only from tracked files outside the unpublished folders; no route returns other data.
- The copy script rebuilds a checkout that installs and builds.
- Both limits are consulted before D1 on every write route.
- Suggestions are private until published; questions can never be published.
- Threads are deleted 180 days after their last activity.
- `pnpm check` passes; work logged in `docs/log/2026-12-26-fabric-protocol.md`.

## Out of scope

- Merging a suggestion automatically, `Reply-To` delivery, email alerts and automatic answers.
