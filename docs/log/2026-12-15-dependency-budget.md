# Workspace dependency budget (#6482)

The audit found zero external runtime entries and ten direct root development tools.
Protect both in the repository checks without reading installed modules.

The synthetic repo accepted all seven disallowed entries before the change.
Both tests passed after wiring the check into runRatchets, including an eighth
case where an approved root name hides an npm alias. The current repository
also passes the pre-build checks. This is a local manifest policy check only.
It does not inspect transitive packages or replace the lockfile checks. Remove
retired tools from ROOT_TOOLS in the same dependency PR. No runtime or GPU work.
