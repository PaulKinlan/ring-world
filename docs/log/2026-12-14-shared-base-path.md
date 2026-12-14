# Shared worlds under a deployment prefix (#6210)

The copied URL included the project prefix, but shared feature detection read the raw pathname.
The regression failed both at link recognition and at the worker flag setup. Reuse stripBase for
the shared route predicate and coordinate extraction, then restore the base on user-facing links.
The network endpoints and the production root deployment stay unchanged.

The focused Node run passed 17 tests including both root and /ring-world/ feature activation,
solo and lookalike-prefix checks, and copied location, mode toggle and invite paths.

The first production build preloaded 24 chunks through the shared-world module. Moving the
predicate into the existing base-path boot module restores the 10-chunk limit. The production
build and repository budget check passed without changing any thresholds.
