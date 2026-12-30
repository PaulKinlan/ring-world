# Fabric protocol support (#7578)

Claude Code, project thread. Added `/_fabric` (discovery, suggestions, questions), the `Link` header on
HTML pages, `/admin/fabric` and its API, a migration, retention in the hourly cron, and privacy page
entries. Paul then chose to publish the source, so the deploy build writes a snapshot for
`/_fabric/source`, `/_fabric/fork` hands out a copy script, and suggestions can carry exact edits.

The full check here passes except `skeleton-copy` and `skeleton-shared` browser tests, whose screenshots do not
change after input in this container. Both fail the same way alone and on a clean `main` checkout.

Found and left alone: the privacy page says "the code is public" and that its history is in the source
repository. The GitHub repository is private today, though its files are now readable through Fabric.
