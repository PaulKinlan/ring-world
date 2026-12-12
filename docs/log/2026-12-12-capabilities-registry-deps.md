# Capabilities registry workspace scaffold — 2026-12-12

Fleet cap-reg (openai-codex/gpt-6.3-astra), first PR for #4865.

Generated `packages/capabilities` with `pnpm new:package` at layer 4. Added a Node test script and a dev-only link to `@arcward/perfkit` for the search budget test. `pnpm install --lockfile-only --offline` added just the six-line workspace importer. Biome formatted the generated config.

The entry point is empty. The registry, tests and 100-capability search measurements follow in a separate PR after the dependency change lands. No app imports, runtime dependencies or default behaviour change.
