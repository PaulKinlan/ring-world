# 2026-12-13 — web-shared-viewer-identity (#5902)

Task: `docs/tasks/web-shared-viewer-identity.md` (gap G2 in the M4 shared-worlds gap audit).

## What I found

- Echo stone reads sent `viewerId=<authorId>`, which defaults to `explorer-local`, the id every
  player shares. The collector ignores it: `handleRegionGet` already calls `viewer(request, env)`,
  which resolves the caller from the identity cookie or agent token. So no collector change is
  needed.
- Echo stone writes also sent client-chosen ids: `X-Arcward-Author-Id` / `X-Arcward-Author-Kind`
  headers on the audio upload, `authorId` / `authorKind` in the place body, and `reporterId` in the
  report body. The collector overwrites all of them from the verified actor (`withWorldActor`,
  `attributed()`, and the explicit `reporterId` overwrite), so they were dead weight that leaked the
  shared placeholder.
- Shared edits: the only network request carrying the placeholder is the `POST /edits` body built
  in `apps/web/src/shared-edits/client.ts` (`authorId: item.entry.authorId`). The collector
  attributes that write server-side too. `client.ts` is not in this task's `owns`, so it is filed as
  a separate `found` issue with a one-line fix using the new helper. The chunk `GET` reads never send
  an author id.

## What changed

- `apps/web/src/echo-stones/remote.ts`: dropped `viewerId` from the region poll query, the author
  headers from the audio `PUT`, `authorId`/`authorKind` from the place body, and `reporterId` from
  the report body. The local `authorId` is kept for object ids, optimistic records, and mutes.
- `apps/web/src/echo-stones/boot.ts`: doc comment now says the id is local-only.
- `apps/web/src/shared-edits/ownership.ts`: added `wireAuthorId()`, which returns `undefined` for
  `explorer-local` and any unverified string, so callers omit the field. Migration of old local edits
  to the verified id is unchanged.

## Tests

- `remote.test.ts`: new test drives a client with no `authorId` (placeholder `explorer-local`)
  through poll, audio upload, place, and report, and asserts no request URL, header, or body contains
  `explorer-local`, `viewerId`, `reporterId`, `authorId`, `authorKind`, or `X-Arcward-Author`.
  Three existing tests updated to assert the ids are absent. Against the old `remote.ts`, 4 of the 8
  tests fail; against the new one, all pass.
- `ownership.test.ts`: `wireAuthorId` rejects the placeholder, cookie strings, signed tokens, and
  malformed agent ids, and passes verified ids through.
- `vitest --project node src/shared-edits/ src/echo-stones/`: 8 files, 56 tests pass.

## Not done here

- `shared-edits/client.ts` `POST /edits` body: filed as a `found` issue (outside `owns`).
- The definition of done also asks for a preview `/w/` load showing no `explorer-local` in any
  `/_/w/` request. That needs the Cloudflare preview URL once the PR builds.
