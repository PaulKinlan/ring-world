# Sidekick building security regressions — fleet implementer

Weekly security audit playbook (#7203): run `pnpm check` with
`apps/web/src/sidekick/redteam-build/` in scope. Check shared-world context,
owner provenance, modification permission, part limits and layout isolation.
