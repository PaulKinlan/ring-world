# Shared capability registry — 2026-12-12

Fleet cap-reg (openai-codex/gpt-6.3-astra), #4865. Starting from the workspace scaffold in #5310. This change is confined to the pure TypeScript registry, generated surface definitions, argument checks and offline search. App adapters and migrating existing tools are separate tasks.

The registry separates metadata from handlers. WebMCP validates before dispatching to the bound context. Remote MCP and Prompt API descriptors carry no handlers. Validation handles the tool schema subset (objects, arrays, scalar types, enums, bounds and lengths), copies own data fields, drops prototype keys and clamps numeric bounds. Effect and rate policy remain the caller's responsibility.

The offline index stores only sidekick-visible tools, interns input schemas and scores exact tokens by name, tag, then summary. Bind `createToolSearch(obs)` in the caller for one `sidekick.search.miss` event per miss without sending query text. The pure lookup has no runtime dependency.

Both test files failed against the empty scaffold before implementation. `pnpm test capabilities` now passes 8 tests; package typecheck and lint pass. `measureBudget` used 3 warmups and 7 rounds of 100 two-word searches matching all 100 fixture tools: 7,322 index bytes and 0.00829 ms/search raw and normalised (target <0.2 ms, 10× test guard). A Node smoke check loaded cloned index bytes, found `terrain.flatten` by tag, ran its WebMCP handler with radius 99 clamped to 6, then delivered a miss through the real `@arcward/obs` recorder over a MessageChannel. Only the event name, thread and timestamp were recorded, not the query. No DOM, GPU or app entry point changed.
