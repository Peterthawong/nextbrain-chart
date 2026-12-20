"""Payments by hand. Commands that change something only show what they would do until you add --apply.

    python scripts/payments.py list                                  problems, and refunds waiting for a transfer
    python scripts/payments.py reconcile --days 30                   add credits for payments that we missed
    python scripts/payments.py refund ord_... --note "why"           give back the unused share of the price
    python scripts/payments.py refund ord_... --full --note "why"    give back everything, e.g. paid twice by mistake
    python scripts/payments.py refund-done ord_... --ref BANKREF     after you made the transfer
    python scripts/payments.py resolve KEY --note "what was done"

Needs DATABASE_URL, and OMISE_SECRET_KEY for reconcile. Omise cannot return PromptPay payments: first run
"refund --apply", which fixes the amount and takes the credits away, then transfer the money yourself.
Do not put names or bank account numbers in notes.
"""
import argparse
import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import billing  # noqa: E402
import db  # noqa: E402
import orders  # noqa: E402

THAI_TIME = timezone(timedelta(hours=7))


def when(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, THAI_TIME).strftime("%Y-%m-%d %H:%M")


def baht(satang: int) -> str:
    return f"{satang / 100:.2f} THB"


def show_list() -> None:
    issues = orders.open_issues()
    with db.connect() as conn:
        refunds = conn.execute("SELECT order_id, user_id, refund_satang, refund_started_at FROM payment_orders "
                               "WHERE refund_satang IS NOT NULL AND refunded_at IS NULL ORDER BY refund_started_at").fetchall()
    print(f"Problems: {len(issues)}")
    for issue in issues:
        print(f"  {when(issue['created_at'])}  {issue['issue_key']}  {issue['detail']}")
    print(f"Refunds to transfer: {len(refunds)}")
    for row in refunds:
        print(f"  {when(row['refund_started_at'])}  {row['order_id']}  {baht(row['refund_satang'])}  {row['user_id']}")


def refund(args: argparse.Namespace) -> None:
    offer = orders.refund_offer(args.order, full=args.full)
    print(f"Order {offer['order_id']} of {offer['user_id']}: bought {offer['credits_bought']}, unused {offer['credits_left']}")
    print(f"To transfer: {baht(offer['satang'])}. Credits taken away: {offer['credits_left']}")
    if not args.apply:
        print("Nothing was changed. Add --apply to do it.")
        return
    offer = orders.start_refund(args.order, full=args.full, note=args.note)
    print(f"Done. Now transfer {baht(offer['satang'])} and then run: refund-done {args.order} --ref <bank reference>")


def reconcile(args: argparse.Namespace) -> None:
    if not billing.omise_configured():
        raise ValueError("OMISE_SECRET_KEY is not set")
    if not args.apply:
        print(f"Would go through every charge of the last {args.days} days. Nothing was changed. Add --apply to do it.")
        return
    for outcome, count in sorted(asyncio.run(billing.reconcile(args.days)).items()):
        print(f"  {outcome}: {count}")
    print(f"Problems open: {len(orders.open_issues())}")


parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
commands = parser.add_subparsers(dest="command", required=True)
commands.add_parser("list")
sub = commands.add_parser("reconcile")
sub.add_argument("--days", type=int, default=billing.RECONCILE_DAYS, choices=range(1, 401), metavar="1-400")
sub.add_argument("--apply", action="store_true")
sub = commands.add_parser("refund")
sub.add_argument("order")
sub.add_argument("--full", action="store_true")
sub.add_argument("--note", required=True)
sub.add_argument("--apply", action="store_true")
sub = commands.add_parser("refund-done")
sub.add_argument("order")
sub.add_argument("--ref", required=True)
sub = commands.add_parser("resolve")
sub.add_argument("key")
sub.add_argument("--note", required=True)
args = parser.parse_args()

if not db.is_postgres():
    sys.exit("DATABASE_URL is not set")
try:
    db.require_current_schema()
    if args.command == "list":
        show_list()
    elif args.command == "refund":
        refund(args)
    elif args.command == "reconcile":
        reconcile(args)
    elif args.command == "refund-done":
        print("Recorded." if orders.finish_refund(args.order, args.ref) else "This order has no refund waiting for a transfer.")
    else:
        print("Resolved." if orders.resolve_issue(args.key, args.note) else "There is no open problem with this key.")
except (ValueError, billing.BillingError, db.StoreError) as exc:
    sys.exit(f"Not done: {exc}")
finally:
    db.close()
