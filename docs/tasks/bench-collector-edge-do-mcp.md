---
id: bench-collector-edge-do-mcp
title: "Pure JS/TS edge Worker benchmark suite for @arcward/collector: router, headers, D1 obs ingest, 44B DO pose fan-out & /mcp worldgen"
milestone: M4
wave: 38
package: apps/collector
owns:
  - apps/collector/src/**/*.bench.ts
  - apps/collector/package.json
depends_on: []
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 22-multiplayer.md
  - 37-mcp-webmcp-and-shared-worlds.md
  - 65-client-first-layering-and-transport.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Establish a dedicated pure-JS/TS benchmark suite for `@arcward/collector` (`35,212` runtime TS LOC, `0` `.bench.ts` files today). Because Cloudflare Workers (`workerd`) **forbids dynamic `new WebAssembly.Module(bytes)` compilation at the V8 isolate level**, every single server/edge code path — including `/mcp` deterministic worldgen probes, Durable Object `44`-byte pose fan-out, HTTP routing, COOP/COEP/CSP header stamping, early-hints, and D1 observability batch ingestion — runs **100% pure JS/TS in production**. Benchmarking `@arcward/collector` directly against Cloudflare Worker CPU-time ceilings (`<= 10 ms` free / `<= 50 ms` standard per request) ensures pure-TS edge paths stay fast, allocation-lean, and never silently regress when shared packages (`worldgen`, `sim`, `detmath`) optimize WASM while neglecting pure-TS fallbacks!

## Consumes

- Existing `@arcward/collector` modules (`router.ts`, `headers.ts`, `early-hints.ts`, `routes/**`, `presence-do/**`, `mcp/**`, `shared-edits/**`, `lib/**`) with lightweight in-memory mock `D1Database` / `WebSocket` / `DurableObjectStorage` fakes (matching existing `worker.test.ts` harnesses).
- Existing pure-TS `workerd` fallback paths in `@arcward/detmath`, `@arcward/worldgen`, `@arcward/sim`, `@arcward/address`, and `@arcward/ringspec`.

## Produces

- `apps/collector/src/edge-router.bench.ts`: pure-TS cold router dispatch, static document COOP/COEP/CSP header stamping (`headers.ts`), `103 Early Hints` header construction (`early-hints.ts`), signed-session verification, and `/_/obs` telemetry payload validation + scrubbing + D1 batch statement prep (`10`, `100`, `500` events/batch).
- `apps/collector/src/presence-do.bench.ts`: pure-TS `RingPresenceDO` and `RegionShardDO` `44`-byte binary `PosePacket` ingress validation, spatial region fan-out across `8`, `32`, and `64` connected WebSocket peers, rate-limiting, and shared-edits merge serialization.
- `apps/collector/src/mcp-worldgen.bench.ts`: pure-TS (`workerd` mode — WASM disabled!) `/mcp` tool execution benchmarks (`inspect_ring`, terrain/water/feature/climate probes, sector survey, shared-edits query) proving that pure-TS fallbacks stay comfortably inside edge Worker CPU budgets without dynamic WASM.
- `apps/collector/package.json`: additive `"bench": "vitest bench --run"` script.

## Steps

1. Inspect `apps/collector/src/{router,headers,early-hints}.ts`, `presence-do/`, `routes/`, and `mcp/` to build clean zero-network in-memory mock bindings (no live Wrangler/Miniflare daemon required for microbenchmarks).
2. Author `edge-router.bench.ts`, `presence-do.bench.ts`, and `mcp-worldgen.bench.ts` measuring pure-JS/TS `p50`/`p95` latency and ops/s, explicitly verifying `workerd`-equivalent pure-TS paths (zero dynamic WASM compilation) on `/mcp` worldgen calls.
3. Add `"bench": "vitest bench --run"` to `apps/collector/package.json` without changing dependencies, `wrangler.jsonc`, or `pnpm-lock.yaml`.
4. Run `pnpm --filter @arcward/collector bench`, `tsc --noEmit`, `biome check`, and `@arcward/collector` Node tests; record full edge Worker pure-JS/TS scorecard in `docs/log/YYYY-MM-DD-bench-collector-edge-do-mcp.md`.

## Definition of done

- `pnpm --filter @arcward/collector bench` runs cleanly in Node (`< 30 s`, zero network/Wrangler required) across router/headers, D1 obs ingest, `44`-byte DO pose fan-out (`8`/`32`/`64` peers), and pure-TS `/mcp` worldgen.
- Reports explicit headroom vs. Cloudflare Worker `10 ms` / `50 ms` CPU budgets and flags any `/mcp` pure-TS worldgen fallback exceeding `10 ms` for `ALGO_TS_FIRST` optimization.
- Zero edits outside `apps/collector/src/**/*.bench.ts` and `apps/collector/package.json` (plus work log).
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Modifying collector runtime routes, Durable Object state, D1 migrations, or `wrangler.jsonc`.
- Editing `packages/*` or `tools/bench`.
