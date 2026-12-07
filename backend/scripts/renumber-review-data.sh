#!/bin/bash

# ストア審査用ユーザー（負のID）の予定・交通・宿泊のIDを、通常データと区別できるよう負の値に振り直す。
# 予定はAPIから作成するため正のIDで採番されるので、作成後にこのスクリプトで移す。
# 既に負のIDの行はそのまま残し、正のIDの行だけを既存の最小値より小さい番号へ順に移す。
# 参照元（交通・宿泊の schedule_id、通知、関連予定）も合わせて書き換え、
# AUTOINCREMENT の採番位置は通常データの最大IDへ戻す。

set -euo pipefail

INSTANCE_ID="${EC2_INSTANCE_ID:?EC2_INSTANCE_ID を設定してください}"
AWS_REGION="${AWS_REGION:-ap-northeast-1}"
REVIEW_USER_ID="${REVIEW_USER_ID:?REVIEW_USER_ID を負の整数で設定してください}"

if ! [[ "$REVIEW_USER_ID" =~ ^-[1-9][0-9]*$ ]]; then
  echo "REVIEW_USER_ID は負の整数にしてください: $REVIEW_USER_ID" >&2
  exit 1
fi

REMOTE_COMMAND=$(cat <<EOF
set -euo pipefail
pid=\$(systemctl show live-schedule-api -p MainPID --value)
python3 - "\$pid" "$REVIEW_USER_ID" <<'REMOTE'
import json, os, sqlite3, sys, time
pid, uid = sys.argv[1], int(sys.argv[2])
assert uid < 0
env = dict(x.split(b"=", 1) for x in open(f"/proc/{pid}/environ", "rb").read().split(b"\0") if b"=" in x)
path = env.get(b"DATABASE_URL", b"sqlite://data/app.db").decode().removeprefix("sqlite:").removeprefix("//").split("?")[0]
if not path.startswith("/"):
    path = os.path.join(os.readlink(f"/proc/{pid}/cwd"), path)
con = sqlite3.connect(path, timeout=10)
backup = f"{path}.bak-review-renumber-{time.strftime('%Y%m%d-%H%M%S')}"
with sqlite3.connect(backup) as dst:
    con.backup(dst)
print("BACKUP_FILE=" + backup)

def next_ids(table):
    n = min(con.execute(f"SELECT COALESCE(MIN(id), 0) FROM {table}").fetchone()[0], 0)
    while True:
        n -= 1
        yield n

with con:
    con.execute("BEGIN IMMEDIATE")
    schedule_map = {}
    ids = next_ids("schedules")
    for (old,) in con.execute("SELECT id FROM schedules WHERE user_id = ? AND id > 0 ORDER BY id", (uid,)).fetchall():
        new = next(ids)
        schedule_map[old] = new
        con.execute("UPDATE schedules SET id = ? WHERE id = ?", (new, old))
        for table in ("traffics", "stays", "notifications"):
            con.execute(f"UPDATE {table} SET schedule_id = ? WHERE schedule_id = ?", (new, old))
    for sid, related in con.execute("SELECT id, related_schedule_ids FROM schedules WHERE user_id = ? AND related_schedule_ids IS NOT NULL", (uid,)).fetchall():
        try:
            values = json.loads(related)
        except ValueError:
            continue
        if isinstance(values, list):
            mapped = [schedule_map.get(v, v) for v in values]
            if mapped != values:
                con.execute("UPDATE schedules SET related_schedule_ids = ? WHERE id = ?", (json.dumps(mapped), sid))

    owned = "(owner_user_id = ? OR schedule_id IN (SELECT id FROM schedules WHERE user_id = ?)) AND id > 0"
    for table, ref in (("traffics", "traffic_id"), ("stays", "stay_id")):
        ids = next_ids(table)
        for (old,) in con.execute(f"SELECT id FROM {table} WHERE {owned} ORDER BY id", (uid, uid)).fetchall():
            new = next(ids)
            con.execute(f"UPDATE {table} SET id = ? WHERE id = ?", (new, old))
            con.execute(f"UPDATE notifications SET {ref} = ? WHERE {ref} = ?", (new, old))

    for table in ("schedules", "traffics", "stays"):
        con.execute(f"UPDATE sqlite_sequence SET seq = (SELECT COALESCE(MAX(id), 0) FROM {table}) WHERE name = ?", (table,))

for row in con.execute("SELECT 'schedule', id, title FROM schedules WHERE user_id = ? ORDER BY id DESC", (uid,)):
    print(*row, sep="\t")
for table in ("traffics", "stays"):
    for row in con.execute(f"SELECT ?, id, schedule_id FROM {table} WHERE schedule_id IN (SELECT id FROM schedules WHERE user_id = ?) ORDER BY id DESC", (table, uid)):
        print(*row, sep="\t")
for row in con.execute("SELECT name, seq FROM sqlite_sequence WHERE name IN ('schedules', 'traffics', 'stays')"):
    print(*row, sep="\t")
REMOTE
EOF
)

PARAMETERS=$(jq -n --arg command "$REMOTE_COMMAND" '{commands: [$command]}')
COMMAND_ID=$(
  aws ssm send-command \
    --region "$AWS_REGION" \
    --instance-ids "$INSTANCE_ID" \
    --document-name AWS-RunShellScript \
    --comment "Renumber store review data for user $REVIEW_USER_ID" \
    --parameters "$PARAMETERS" \
    --query 'Command.CommandId' \
    --output text
)

aws ssm wait command-executed \
  --region "$AWS_REGION" \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID" || true

RESULT=$(aws ssm get-command-invocation \
  --region "$AWS_REGION" \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID" \
  --query '{Status:Status,StandardOutput:StandardOutputContent,StandardError:StandardErrorContent}')
echo "$RESULT"
if [[ "$(jq -r .Status <<<"$RESULT")" != "Success" ]]; then
  echo "IDの振り直しに失敗しました" >&2
  exit 1
fi
