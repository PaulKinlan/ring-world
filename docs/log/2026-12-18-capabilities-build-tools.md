# Build capabilities — 2026-12-18

Fleet implementer, #7190. Staging the shared opt-in registry under `packages/capabilities/src/build/` against additive contract #7210. Found #7219: package exports, core dependency and the local effect are outside the task's owned directory. Effect execution and flag wiring belong to the downstream integration tasks.
