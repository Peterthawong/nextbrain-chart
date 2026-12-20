#!/usr/bin/env bash
# Encrypted copy of the database. Needs age and pg_dump of the same major version as the server.
#
#   DATABASE_URL=... BACKUP_AGE_RECIPIENT=age1... scripts/backup_db.sh <folder>
#
# BACKUP_AGE_RECIPIENT is the public key, so this machine can write backups but cannot read them.
# Keep the private key somewhere else. Without it no backup can be restored.
set -euo pipefail
: "${DATABASE_URL:?is not set}" "${BACKUP_AGE_RECIPIENT:?is not set}"
folder="${1:?usage: backup_db.sh <folder>}"
umask 077
mkdir -p "$folder"
file="$folder/nextbrain-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
trap 'rm -f "$file.part"' EXIT

"$(dirname "$0")/check_pg_version.sh" pg_dump "$DATABASE_URL"

# The AI cache can be rebuilt, so only its table definition is saved.
pg_dump --format=custom --no-owner --no-acl --exclude-table-data=ai_cache "$DATABASE_URL" \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$file.part"
mv "$file.part" "$file"
echo "$file"
