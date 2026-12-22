# Build tools: verify the PR head

Fleet implementer, #7190 / #7220. Reviewed the cloud batch failure and the existing integration commits. The batch lacked `wat2wasm`; the features suite invokes it even in containers without WABT (#7397). With WABT 1.0.34 both worldgen features tests passed and the rebuild matched (grid 4087 B, probe 4057 B). No worldgen changes here.

After frozen install, all 26 capabilities tests passed, including six build tests. Merged #7363 from main; the initial check had started against the previous base, so the final check receipt and result belong on the PR for the new head. Execution and page wiring remain separate (#7205).

Review follow-up: picked up 0ef285516, which removed placement tags. Two new boundary tests failed: the registry clamps min/max (silently changing edits), 32 vertical cells exceed the height cap, and 32 owner tags were refused. Switched to rejecting enums for 0–2 material slots and 1–32 horizontal cells, checked vertical deltas against the core height and step (21 cells), and matched #7236's 32 × 64 tag limits for private saves. All 28 package tests, typecheck and Biome passed.
