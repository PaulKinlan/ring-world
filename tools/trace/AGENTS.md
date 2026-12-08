# @arcward/tool-trace

`pnpm trace`: launch Chrome and record a full trace (DevTools and Perfetto) of a world address or bench scene.

- **Layer:** 8. May depend only on packages of a lower layer.
<<<<<<< HEAD
- **Tasks:** `trace-cli` (see `docs/tasks/`, issue #59). User guide: `TRACE.md`.
=======
>>>>>>> origin/main
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports.

## Test in under 30 seconds

```
pnpm test tool-trace
```

## Do not touch

Files outside this folder.
