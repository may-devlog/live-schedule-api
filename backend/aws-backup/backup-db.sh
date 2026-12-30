#!/usr/bin/env bash
set -euo pipefail

S3_BUCKET="${1:?S3 bucket is required}"
GITHUB_RUN_ID="${2:?GitHub run ID is required}"
SERVICE="live-schedule-api"
MAIN_PID="$(systemctl show "$SERVICE" --property=MainPID --value)"
WORKING_DIR="$(systemctl show "$SERVICE" --property=WorkingDirectory --value)"

if [[ -z "$MAIN_PID" || "$MAIN_PID" == "0" ]]; then
  echo "The $SERVICE service is not running." >&2
  exit 1
fi

DATABASE_URL="$(tr '\0' '\n' < "/proc/$MAIN_PID/environ" | sed -n 's/^DATABASE_URL=//p' | head -n 1)"
[[ -n "$DATABASE_URL" ]] || DATABASE_URL="sqlite://data/app.db"

export BACKUP_DATABASE_URL="$DATABASE_URL"
export BACKUP_WORKING_DIR="$WORKING_DIR"
BACKUP_DIR="$(mktemp -d /tmp/live-schedule-backup.XXXXXX)"
trap 'rm -rf "$BACKUP_DIR"' EXIT
export BACKUP_DIR

python3 <<'PYTHON'
import os
import pathlib
import sqlite3

database_url = os.environ["BACKUP_DATABASE_URL"].split("?", 1)[0]
working_dir = pathlib.Path(os.environ["BACKUP_WORKING_DIR"] or ".")
if database_url.startswith("sqlite://"):
    database_path = database_url[len("sqlite://"):]
elif database_url.startswith("sqlite:"):
    database_path = database_url[len("sqlite:"):]
else:
    raise SystemExit("DATABASE_URL is not SQLite; refusing to continue.")

source = pathlib.Path(database_path)
if not source.is_absolute():
    source = working_dir / source
source = source.resolve()
destination = pathlib.Path(os.environ["BACKUP_DIR"]) / "app.db"
if not source.is_file():
    raise SystemExit(f"Database does not exist: {source}")

source_connection = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=30)
backup_connection = sqlite3.connect(destination)
try:
    source_connection.backup(backup_connection)
finally:
    backup_connection.close()
    source_connection.close()

check_connection = sqlite3.connect(f"file:{destination}?mode=ro", uri=True)
try:
    integrity = check_connection.execute("PRAGMA integrity_check").fetchone()[0]
    table_count = check_connection.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"
    ).fetchone()[0]
    try:
        schedule_count = check_connection.execute("SELECT COUNT(*) FROM schedules").fetchone()[0]
    except sqlite3.Error:
        schedule_count = "not available"
finally:
    check_connection.close()

if integrity != "ok":
    raise SystemExit(f"Backup integrity check failed: {integrity}")
print(f"SQLite backup verified: tables={table_count}, schedules={schedule_count}")
PYTHON

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
YEAR="${TIMESTAMP:0:4}"
MONTH="${TIMESTAMP:4:2}"
# GitHub and AWS can start a backup in the same second, so add mktemp's unique suffix.
ARCHIVE="app.db.${TIMESTAMP}-${BACKUP_DIR##*.}.gz"
gzip -9c "$BACKUP_DIR/app.db" > "$BACKUP_DIR/$ARCHIVE"
(cd "$BACKUP_DIR" && sha256sum "$ARCHIVE" > "$ARCHIVE.sha256")
S3_PREFIX="s3://${S3_BUCKET}/database/${YEAR}/${MONTH}"

aws s3 cp "$BACKUP_DIR/$ARCHIVE" "${S3_PREFIX}/${ARCHIVE}" \
  --only-show-errors \
  --sse AES256 \
  --metadata "github-run-id=${GITHUB_RUN_ID:-unknown},integrity=ok"
aws s3 cp "$BACKUP_DIR/$ARCHIVE.sha256" "${S3_PREFIX}/${ARCHIVE}.sha256" \
  --only-show-errors \
  --sse AES256
aws s3api head-object \
  --bucket "$S3_BUCKET" \
  --key "database/${YEAR}/${MONTH}/${ARCHIVE}" \
  --query '{Size:ContentLength,Encryption:ServerSideEncryption,Metadata:Metadata}'
echo "Backup completed: ${S3_PREFIX}/${ARCHIVE}"
