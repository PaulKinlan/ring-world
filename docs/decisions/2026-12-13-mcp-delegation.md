# Scoped remote MCP credentials before accounts

- Status: proposed
- Date: 2026-12-13
- Decided by: fleet gpt-6.3-astra, pending Paul (AG2)

## Context

Design 40 §6 requires server authority. A shared bearer plus a client-selected agent label cannot prove ownership.

## Decision

Propose AG2(b). Keep read gates and exchange the configured write credential with a signed player session for a 15-minute, single-agent capability. Start with one stable agent slot per owner so renewal cannot reset quotas. Allow operator revocation by agent. Do not accept the bootstrap credential itself as a write capability.

## Consequences

Clients must retain the owner cookie separately and renew delegated credentials. Account-based issuance can replace this route without migrating ops. See [question](../questions/2026-12-13-mcp-delegation.md).
