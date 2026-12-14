# Spin-gravity flag snapshot scope (#6024)

Fleet GPT-6.3 Astra. A YAML check of `spin-gravity`'s `owns` found the flag
file but not `README.md`. The web snapshot test compares the generated table
against that file, so the flag and its row must land together. Updated the task
to allow only the generated `spin-gravity` row and name the command from
`docs/ops/skeleton.md`. The picker, flag and actual regeneration remain for
the integration PR; this change does not add a flag.
