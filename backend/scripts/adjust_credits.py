"""Add or remove credits by hand, for example after a complaint. Shows what would happen; --apply does it.

    DATABASE_URL=... python scripts/adjust_credits.py --user usr_... --change 5 --case TICKET-12 --note "why"

--case can be used once, so running the same command again changes nothing. Every change stays in the ledger.
Added credits are valid for 12 months. Credits are removed from the purchase that expires first.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ai_store  # noqa: E402
import credit_jobs  # noqa: E402
import db  # noqa: E402

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--user", required=True, help="account id (usr_...) or e-mail address")
parser.add_argument("--change", required=True, type=int, help="for example 5 or -5")
parser.add_argument("--case", required=True, help="ticket or other unique name")
parser.add_argument("--note", required=True, help="reason, kept in the ledger")
parser.add_argument("--apply", action="store_true", help="really do it")
args = parser.parse_args()

if not db.is_postgres():
    sys.exit("DATABASE_URL is not set")
try:
    db.require_current_schema()
    with db.connect() as conn:
        found = conn.execute("SELECT id, email FROM users WHERE id = ? OR email = ?", (args.user, args.user)).fetchall()
    if len(found) != 1:
        sys.exit(f"{len(found)} accounts match {args.user}. Use the account id.")
    user = found[0]
    before = ai_store.get_balance(user["id"])
    print(f"Account {user['id']} ({user['email']}): balance {before}, change {args.change:+d}, case {args.case}")
    if not args.apply:
        print("Nothing was changed. Add --apply to do it.")
    elif credit_jobs.adjust(user["id"], args.change, case=args.case, note=args.note):
        print(f"Done. Balance {ai_store.get_balance(user['id'])}")
    else:
        print("This case was already done. Nothing was changed.")
except (ValueError, db.StoreError) as exc:
    sys.exit(f"Not done: {exc}")
finally:
    db.close()
