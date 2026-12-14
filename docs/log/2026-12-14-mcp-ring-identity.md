# Verify geometry before using shared MCP worlds (#6208)

A seed cannot recover custom radius overrides from a canonical hash. A real radius override
and a fabricated hash both produced a runtime with a different world on the original branch.
Return no runtime on a mismatch before creating a simulation, placing an object or caching
geometry. Omit unresolved rows from geometry-dependent activity results and reject orbital
launch queries without an exact base world. No stored rows are changed.

Two regression assertions failed before the change. The canonical-key and world activity
suites then passed all ten tests, including a real Worker rejecting a placement. The final
test also checks the local D1 table for unintended writes.
