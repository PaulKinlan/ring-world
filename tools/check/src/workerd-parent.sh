#!/bin/sh
# Preserve Miniflare's child PID, pipes (including control fd 3) and argument boundaries.
exec /usr/bin/setpriv --pdeathsig KILL -- "${ARCWARD_WORKERD_BIN:?}" "$@"
