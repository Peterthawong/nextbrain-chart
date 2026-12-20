#!/usr/bin/env bash
# Restore a backup into an EMPTY database. Nothing is kept if any part fails.
#
#   TARGET_DATABASE_URL=... scripts/restore_db.sh <file.dump.age> <age-private-key-file>
#
# The target has its own variable name so that the live DATABASE_URL is never used by accident.
set -euo pipefail
: "${TARGET_DATABASE_URL:?is not set}"
file="${1:?usage: restore_db.sh <file.dump.age> <age-private-key-file>}"
key="${2:?usage: restore_db.sh <file.dump.age> <age-private-key-file>}"
umask 077
plain="$(mktemp)"
trap 'rm -f "$plain"' EXIT

"$(dirname "$0")/check_pg_version.sh" pg_restore "$TARGET_DATABASE_URL"

# Decrypt completely first: a damaged or cut-off file must fail before the database is touched.
age --decrypt --identity "$key" --output "$plain" "$file"

tables="$(psql "$TARGET_DATABASE_URL" -X -At -v ON_ERROR_STOP=1 \
  -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
if [ "$tables" != "0" ]; then
  echo "The target database already has $tables tables. Restore into an empty database." >&2
  exit 1
fi
pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname "$TARGET_DATABASE_URL" "$plain"
echo "Restored. Compare scripts/db_report.py with the report saved at backup time."
