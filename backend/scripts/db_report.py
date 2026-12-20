"""Print totals of the database in DATABASE_URL. Run before a backup and after a restore, then compare.

Exit code 1 means money data is inconsistent. Contains no customer ids.
Reads only: it never creates or changes tables.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ai_store  # noqa: E402
import db  # noqa: E402

if not db.is_postgres():
    sys.exit("DATABASE_URL is not set")
try:
    report = ai_store.integrity_report()
except db.StoreError as exc:
    sys.exit(f"Cannot read the database, or it has no tables yet: {exc}")
finally:
    db.close()
print(json.dumps(report, indent=2))
sys.exit(1 if any(report[name] for name in ai_store.INTEGRITY_ERRORS) else 0)
