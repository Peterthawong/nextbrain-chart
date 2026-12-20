#!/usr/bin/env bash
# Stop unless <tool> has the same major version as the server.
# An older pg_dump refuses to run. A newer pg_restore sends settings the server does not know.
set -euo pipefail
tool="$1"
url="$2"
server="$(psql "$url" -X -At -v ON_ERROR_STOP=1 -c "SELECT current_setting('server_version_num')::int / 10000")"
client="$("$tool" --version | grep -oE '[0-9]+' | head -n 1)"
if [ "$server" != "$client" ]; then
  echo "$tool is version $client but the server is version $server. Use $tool $server." >&2
  exit 1
fi
