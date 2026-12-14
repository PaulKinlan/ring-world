---
id: web-shared-viewer-identity
title: "Stop sending the shared explorer-local id on shared-world reads"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/echo-stones/remote.ts
  - apps/web/src/echo-stones/boot.ts
  - apps/web/src/shared-edits/ownership.ts
depends_on: []
critical_path: false
size: S
design: [22-multiplayer.md, 40-security-and-agent-threat-model.md]
---

## Goal

Gap G2: echo stone reads send `viewerId=explorer-local`, the client-chosen id every player
shares, left over from before #4859. Viewer-specific logic (own stones, reports, hide) must use
the server-issued identity, never a client string.

## Steps

1. Tests first: no shared-world request from the web app carries `explorer-local` (or any
   client-chosen author or viewer id) in its URL or body.
2. Echo stones: drop `viewerId` from the query; the collector already knows the caller from
   the identity cookie / presence `guest:<uuid>`. If a route still needs it, read it server-side
   (file an issue for the collector change rather than editing collector files).
3. `ownership.ts`: keep the migration of old local edits to the verified id, but never send
   `DEFAULT_LOCAL_AUTHOR_ID`.

## Definition of done

Tests pass; `pnpm check` passes; a preview `/w/` load shows no `explorer-local` in any
`/_/w/` request.
