# Sidekick build contract (#7187)

Fleet implementer. Added v1 blueprint, job, streamed step and worker message
contracts for design 77 §§1–3. The job request stays local and only place and
modify steps are sim inputs. Core cannot import sim: the wire kinds match its
five current catalogue entries. Keep the list aligned when #7188 expands it.
The wire guards check shapes and scalar limits; #7189 owns geometry, material
and site validation. No feature behaviour or flag changes here.

Tests first: the focused suite failed on the missing module, then passed.
Core typecheck and all 172 tests passed (25 files, 498 ms). Tracked required
public barrel and worker registration outside the owned folder in #7208.
