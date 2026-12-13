# Which remote MCP calls need credentials (AG2)?

- Status: open
- Date: 2026-12-13
- Asked by: fleet gpt-6.3-astra

## Context

Design 40 requires verified writes before accounts. The current deployment can also restrict reads with MCP_API_TOKENS.

## Options

- A. Require operator accounts for all calls (37 AG2a); keep writes locked until accounts ship.
- B. Keep anonymous rate-limited reads by default, require scoped credentials for writes (AG2b, recommended).

## Recommendation

B preserves public exploration while removing client-selected authors. Existing private deployments can still gate reads.
