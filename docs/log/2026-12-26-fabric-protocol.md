# Fabric protocol support (#7578)

Claude Code, project thread. Added `/_fabric` (discovery, suggestions, questions), the `Link` header on
HTML pages, `/admin/fabric` and its API, a migration, retention in the hourly cron, and privacy page
entries. Source is not published because the repository is private.

The full check here passes except `skeleton-copy` and `skeleton-shared` browser tests, whose screenshots do not
change after input in this container. Both fail the same way alone and on a clean `main` checkout.

Found and left alone: the privacy page says "the code is public" and that its history is in the source
repository. The repository is private today, so that wording needs Paul's correction or a public repository.
