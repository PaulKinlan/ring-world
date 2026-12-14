# Log: Shared-World Routing & Invites Under Vite Base Path (#6210)

- **Issue:** #6210 (`bug`)
- **Branch:** `antigravity/fix-6210-shared-world-base-path`
- **Contributor:** `[antigravity wave41-builder]`

## Investigation

Follow-up to #6005 (`apps/web/src/base-path.ts`). When deployed under a non-root Vite `BASE_URL` (e.g. `/ring-world/`):
- Opening `/ring-world/w/<ring>` currently bypasses cold shared-world flags, stubs, clients, and routes whose path checks only compare against root `/w` or `/w/...` without stripping the configured base prefix.
- Mode switches, invite builders, and navigation helpers need to preserve the configured Vite base prefix cleanly while keeping root `/`, solo `/r/`, opt-outs, similar prefixes (`/w-foo`, `/ring-world-2/w/...`, `/x/w/...`), coordinates, and query params intact.

*(Implementation and verification measurements in progress.)*
