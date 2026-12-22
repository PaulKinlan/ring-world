# Build capabilities — 2026-12-18

Fleet implementer, #7190. Staging the shared opt-in registry under `packages/capabilities/src/build/` against additive contract #7210. Found #7219: package exports, core dependency and the local effect are outside the task's owned directory. Effect execution and flag wiring belong to the downstream integration tasks.

Added tests first (missing module), then six definitions and the two-flag factory. Script and library IDs are numeric owner-local handles so no script source or arbitrary names enter schemas. The caller resolves handles; descriptions reconstruct counts from known kinds. `pnpm --filter @arcward/capabilities test:node`: 25 passed including five new tests. Biome passed. Package typecheck fails TS2322 because the registry lacks the required `local` effect (#7219). Keep draft until #7219 and #7210/#7208 land; replace the temporary constants and part checks with core imports and guards, then run the full check.
