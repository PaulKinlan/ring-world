---
id: collector-identity
title: "Server-issued shared write and remote MCP identities"
milestone: M4
wave: 19
package: apps/collector
owns:
  - apps/collector/src/identity/**
  - apps/collector/src/routes/world*.ts
  - apps/collector/src/routes/shared-edits*.ts
  - apps/collector/src/routes/echo-stones*.ts
  - apps/collector/src/shared-edits/{store,validate}.ts
  - apps/collector/src/echo-stones/{store,validate}.ts
  - apps/collector/src/mcp/{handler,types,tools,write-lock.test,mcp.test}.ts
  - apps/collector/src/{router,env,worker.test,lib/rate-limit-coverage.test}.ts
  - apps/collector/migrations/*agent-credentials.sql
  - docs/ops/mcp.md
depends_on: [collector-day-atlas]
critical_path: true
size: M
design: [22-multiplayer.md, 37-mcp-webmcp-and-shared-worlds.md, 40-security-and-agent-threat-model.md]
---

## Goal

Close #4859: bind every persisted shared write to its verified human or delegated agent.

## Consumes

`resolveServerIdentity(request, env)`, `worldDb(env)`, `checkDualRateLimit` and existing author fields.

## Produces

`handleWorld`, `handleSharedEdits`, `handleEchoStones` and `handleMcp` keep their request/response signatures. MCP writes require a short-lived revocable bearer for one server-minted agent.

## Steps

1. Test two cookies, spoofed attribution, owner checks, missing and invalid credentials.
2. Bind attribution before quotas, replay checks and storage. Enforce MCP delegation and document provisioning.

## Definition of done

Route and Worker tests cover #4859 and existing limits. Run collector tests and pnpm check. Check preview behind existing shared-world features; authentication itself must never be flag-bypassable. No GPU work.

## Out of scope

Accounts, sidekick activation, UI and op format changes.
