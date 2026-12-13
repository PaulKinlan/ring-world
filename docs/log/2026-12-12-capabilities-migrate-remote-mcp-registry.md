# Remote MCP registry integration — 2026-12-12

Fleet gh-4867 (GPT-6.3 Astra), resuming #5503 for #4867 after the handler extraction.

Bound the Worker handlers to `defineCapability` using the ordered remote names from #5489. Only those aliases are published and callable. `toRemoteMcpTools` supplies descriptions and schemas; the adapter retains the original annotations and JSON field order. The registry effect selects bearer enforcement and dual limits. The existing per-handler validation stays in place to preserve MCP errors and optional argument behaviour. No sidekick surface or new public name is enabled.

At 8177a323b, collector typecheck and `VITEST_MAX_WORKERS=1 pnpm test collector` passed (437 tests in 59 files, including rate-limit coverage). The horizon topo-card test measured 0.104 ms normalized, 0.232 ms raw against 5 ms. Ran `node tools/mcp-explorer/src/cli.ts compare-generators --url <endpoint> --json` against `pnpm dev` at localhost:5173/mcp and [the Worker preview](https://53f8b4f3-arcward.kinlan-test.workers.dev/mcp); all 27 generators and 4 presets matched exactly.

Dependency-only #5437 must land before this migration. Workspace check receipts are recorded separately on each PR.
