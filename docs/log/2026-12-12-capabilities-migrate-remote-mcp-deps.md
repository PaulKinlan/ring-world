# Link the collector to the capabilities registry — 2026-12-12

First PR for #4867. Added the layer-4 workspace dependency to the layer-7 collector and its lockfile importer. No external versions, handlers or published tools change. The MCP migration follows separately.

`pnpm install --frozen-lockfile --offline` passed (4.1 s). From `apps/collector`, Node resolved `@arcward/capabilities` to `packages/capabilities/src/index.ts`.
