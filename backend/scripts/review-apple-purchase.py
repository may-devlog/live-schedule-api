#!/usr/bin/env python3
"""Resolve an ambiguous Apple purchase only after support checks its outcome."""

import argparse
import sqlite3
import uuid
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    actions = parser.add_subparsers(dest="action", required=True)
    hold = actions.add_parser("hold", help="Pause Apple retries while support verifies the purchase")
    hold.add_argument("user_id", type=int)
    for action in ("release", "resume"):
        command = actions.add_parser(action)
        command.add_argument("user_id", type=int)
        command.add_argument("review_id", type=uuid.UUID)
        if action == "release":
            command.add_argument(
                "--confirmed-all-apple-purchase-flows-ended",
                required=True,
                action="store_true",
                help="Confirm that all previously authorized Apple purchase flows have ended on every device",
            )
            command.add_argument(
                "--confirmed-no-pending-or-charge",
                required=True,
                action="store_true",
                help="Confirm no Apple purchase is pending or charged after all purchase flows have ended",
            )
    args = parser.parse_args()

    with sqlite3.connect(args.database.resolve().as_uri() + "?mode=rw", uri=True) as db:
        if args.action == "hold":
            review_id = str(uuid.uuid4())
            result = db.execute(
                """UPDATE billing_attempts SET apple_state = 'support_review', apple_launch_id = ?
                   WHERE user_id = ? AND provider = 'apple' AND apple_state = 'resumed'""",
                (review_id, args.user_id),
            )
        else:
            criteria = """WHERE user_id = ? AND provider = 'apple'
                            AND apple_state = 'support_review' AND apple_launch_id = ?"""
            statement = (
                "DELETE FROM billing_attempts "
                if args.action == "release"
                else "UPDATE billing_attempts SET apple_state = 'resumed', apple_launch_id = NULL "
            )
            result = db.execute(statement + criteria, (args.user_id, str(args.review_id)))

        if result.rowcount != 1:
            parser.exit(1, "Purchase is absent, pending, or no longer matches this review. No changes made.\n")

    print(f"Review ID: {review_id}" if args.action == "hold" else "Updated one Apple purchase reservation.")


if __name__ == "__main__":
    main()
