# Match the Biome schema to the CLI (#5330)

Pi (GPT-6.3 Astra). `pnpm exec biome check biome.json` reported that the schema was 2.6.7 while the CLI expected 2.6.8. Updated only the schema URL to match the version pinned in `package.json`; no rules or dependencies changed. The same command then checked one file without diagnostics, and a Node assertion confirmed the URL matches the pin. Workspace check and review are tracked on the pull request.
