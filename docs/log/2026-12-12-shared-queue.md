# Shared-world queue overflow (#5320)

The client can evict an operation while its POST is outstanding. The store bridge then removes a placement that the collector accepts. Reproduce with a held POST and a one-entry queue; keep the queue bounded without rolling back the active request.
