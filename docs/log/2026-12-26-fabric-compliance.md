# Fabric answers match the protocol

Claude Code, project thread. Paul ran the Fabric Protocol Lab's probe on `/_fabric` and it failed. Compared with
https://fabric.stevekrouse.com/protocol, `app` was a name instead of an address, the other addresses were
whole instead of paths, `source` was not the version's own path, declined suggestions had a status the protocol
does not name, there was no `answer`, and the inbox answered in JSON without an ETag. All fixed. `/_fabric` also
links to itself, and `/llms.txt` gives the same instructions.
