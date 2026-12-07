#!/bin/bash

# ストア審査専用ユーザーを、一般ユーザー登録を開放せずに本番 SQLite データベースへ作成する。
#
# 審査用ユーザーは通常ユーザーと区別するため負の固定IDで作成する。
# ストアごとに別アカウントを使い、片方の審査で退会されても他方へ影響しないようにする。
#   App Store   : REVIEW_USER_ID=-1 REVIEW_EMAIL=app-review@genbgt.com  REVIEW_SHARE_ID=app-review
#   Google Play : REVIEW_USER_ID=-2 REVIEW_EMAIL=play-review@genbgt.com REVIEW_SHARE_ID=play-review
#
# 同じIDとメールアドレスのユーザーが既にある場合はパスワードとプランを更新する。
# パスワードはbcryptハッシュにしてから送るため、平文はサーバーやSSMの履歴に残らない。
# サンプル予定がない場合は、APIから非公開のサンプル予定・交通・宿泊を作成し、
# renumber-review-data.sh で予定・交通・宿泊のIDも負の値へ振り直す。

set -euo pipefail

INSTANCE_ID="${EC2_INSTANCE_ID:?EC2_INSTANCE_ID を設定してください}"
AWS_REGION="${AWS_REGION:-ap-northeast-1}"
API_BASE="${API_BASE:-https://api.genbgt.com}"
REVIEW_USER_ID="${REVIEW_USER_ID:?REVIEW_USER_ID を負の整数で設定してください（App Store: -1, Google Play: -2）}"
REVIEW_EMAIL="${REVIEW_EMAIL:?REVIEW_EMAIL を設定してください}"
REVIEW_SHARE_ID="${REVIEW_SHARE_ID:?REVIEW_SHARE_ID を設定してください}"
REVIEW_DISPLAY_NAME="${REVIEW_DISPLAY_NAME:-App Review}"
REVIEW_PLAN="${REVIEW_PLAN:-free}"
REVIEW_PASSWORD="${REVIEW_PASSWORD:-Review9$(openssl rand -hex 12)}"
CREDENTIALS_FILE="${CREDENTIALS_FILE:-}"

if ! [[ "$REVIEW_USER_ID" =~ ^-[1-9][0-9]*$ ]]; then
  echo "REVIEW_USER_ID は負の整数にしてください: $REVIEW_USER_ID" >&2
  exit 1
fi
if [[ "$REVIEW_PLAN" != "free" && "$REVIEW_PLAN" != "premium" ]]; then
  echo "REVIEW_PLAN は free か premium にしてください: $REVIEW_PLAN" >&2
  exit 1
fi

PASSWORD_HASH=$(htpasswd -nbBC 12 "" "$REVIEW_PASSWORD" | tr -d ':\n')

CONFIG=$(jq -n -c \
  --argjson id "$REVIEW_USER_ID" \
  --arg email "$REVIEW_EMAIL" \
  --arg share_id "$REVIEW_SHARE_ID" \
  --arg display_name "$REVIEW_DISPLAY_NAME" \
  --arg plan "$REVIEW_PLAN" \
  --arg password_hash "$PASSWORD_HASH" \
  '{id:$id,email:$email,share_id:$share_id,display_name:$display_name,plan:$plan,password_hash:$password_hash}' | base64 | tr -d '\n')

REMOTE_COMMAND=$(cat <<EOF
set -euo pipefail
pid=\$(systemctl show live-schedule-api -p MainPID --value)
REVIEW_CONFIG='$CONFIG' python3 - "\$pid" <<'REMOTE'
import base64, json, os, sqlite3, sys, time
cfg = json.loads(base64.b64decode(os.environ["REVIEW_CONFIG"]))
pid = sys.argv[1]
env = dict(x.split(b"=", 1) for x in open(f"/proc/{pid}/environ", "rb").read().split(b"\0") if b"=" in x)
path = env.get(b"DATABASE_URL", b"sqlite://data/app.db").decode().removeprefix("sqlite:").removeprefix("//").split("?")[0]
if not path.startswith("/"):
    path = os.path.join(os.readlink(f"/proc/{pid}/cwd"), path)
con = sqlite3.connect(path, timeout=10)
backup = f"{path}.bak-review-user-{time.strftime('%Y%m%d-%H%M%S')}"
with sqlite3.connect(backup) as dst:
    con.backup(dst)
print("BACKUP_FILE=" + backup)
now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
with con:
    con.execute("BEGIN IMMEDIATE")
    by_id = con.execute("SELECT email FROM users WHERE id = ?", (cfg["id"],)).fetchone()
    by_email = con.execute("SELECT id FROM users WHERE email = ?", (cfg["email"],)).fetchone()
    by_share = con.execute("SELECT id FROM users WHERE share_id = ?", (cfg["share_id"],)).fetchone()
    if by_id and by_id[0] != cfg["email"]:
        sys.exit(f"ID {cfg['id']} は別のメールアドレスで使用中です")
    if by_email and by_email[0] != cfg["id"]:
        sys.exit(f"{cfg['email']} は別のID {by_email[0]} で登録済みです")
    if by_share and by_share[0] != cfg["id"]:
        sys.exit(f"share_id {cfg['share_id']} は別のユーザーで使用中です")
    premium_started_at = now if cfg["plan"] == "premium" else None
    if by_id:
        con.execute(
            "UPDATE users SET password_hash=?, email_verified=1, share_id=?, display_name=?, sharing_enabled=0, plan=?, "
            "premium_started_at=CASE WHEN ?='premium' THEN COALESCE(premium_started_at, ?) ELSE NULL END, updated_at=? WHERE id=?",
            (cfg["password_hash"], cfg["share_id"], cfg["display_name"], cfg["plan"], cfg["plan"], now, now, cfg["id"]),
        )
        print("UPDATED")
    else:
        con.execute(
            "INSERT INTO users (id, email, password_hash, email_verified, share_id, display_name, sharing_enabled, plan, premium_started_at, created_at, updated_at) "
            "VALUES (?, ?, ?, 1, ?, ?, 0, ?, ?, ?, ?)",
            (cfg["id"], cfg["email"], cfg["password_hash"], cfg["share_id"], cfg["display_name"], cfg["plan"], premium_started_at, now, now),
        )
        print("CREATED")
for row in con.execute("SELECT id, email, email_verified, share_id, display_name, sharing_enabled, plan FROM users WHERE id = ?", (cfg["id"],)):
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
    --comment "Provision store review user $REVIEW_USER_ID" \
    --parameters "$PARAMETERS" \
    --query 'Command.CommandId' \
    --output text
)

aws ssm wait command-executed \
  --region "$AWS_REGION" \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID" || true

aws ssm get-command-invocation \
  --region "$AWS_REGION" \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID" \
  --query '{Status:Status,StandardOutput:StandardOutputContent,StandardError:StandardErrorContent}'

LOGIN_RESPONSE=$(curl -sS -w '\n%{http_code}' \
  -H 'Content-Type: application/json' \
  -d "$(jq -n --arg email "$REVIEW_EMAIL" --arg password "$REVIEW_PASSWORD" '{email:$email,password:$password}')" \
  "$API_BASE/auth/login")
LOGIN_STATUS=$(tail -n 1 <<<"$LOGIN_RESPONSE")
TOKEN=$(sed '$d' <<<"$LOGIN_RESPONSE" | jq -r '.token // empty')

if [[ "$LOGIN_STATUS" != "200" || -z "$TOKEN" ]]; then
  echo "ログイン検証に失敗しました (HTTP $LOGIN_STATUS)" >&2
  exit 1
fi

api() {
  local method=$1 path=$2 body=${3:-}
  curl -fsS -X "$method" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    ${body:+-d "$body"} "$API_BASE$path"
}

if [[ "$(api GET /schedules | jq 'length')" == "0" ]]; then
  SCHEDULE_ID=$(api POST /schedules "$(jq -n '{
    title: "GenBGT Sample Live",
    group: "GenBGT Sample Band",
    date: "2027-03-20",
    open: "17:00",
    start: "18:00",
    end: "20:30",
    category: "ライブ",
    area: "大阪",
    venue: "Sample Hall Osaka",
    seller: "Sample Ticket",
    ticket_fee: 8800,
    drink_fee: 600,
    other: 3000,
    status: "Keep",
    notes: "審査用のサンプル予定です。",
    is_public: false
  }')" | jq -r '.id')

  api POST /traffic "$(jq -n --argjson id "$SCHEDULE_ID" '{schedule_id:$id,date:"2027-03-20",order:1,transportation:"🚄 新幹線",from:"東京",to:"新大阪",fare:14720,return_flag:true}')" >/dev/null
  api POST /stay "$(jq -n --argjson id "$SCHEDULE_ID" '{schedule_id:$id,check_in:"2027-03-20",check_out:"2027-03-21",hotel_name:"Sample Hotel Osaka",fee:9800,breakfast_flag:true,status:"Keep"}')" >/dev/null
  echo "サンプル予定を作成しました (schedule id: $SCHEDULE_ID)"
  REVIEW_USER_ID="$REVIEW_USER_ID" bash "$(dirname "$0")/renumber-review-data.sh"
else
  echo "既存の予定があるため、サンプル予定は作成しませんでした"
fi

if [[ -n "$CREDENTIALS_FILE" ]]; then
  umask 077
  printf '%s\t%s\t%s\n' "$REVIEW_USER_ID" "$REVIEW_EMAIL" "$REVIEW_PASSWORD" >>"$CREDENTIALS_FILE"
  echo "認証情報を $CREDENTIALS_FILE に追記しました"
else
  printf 'REVIEW_EMAIL=%s\n' "$REVIEW_EMAIL"
  printf 'REVIEW_PASSWORD=%s\n' "$REVIEW_PASSWORD"
fi
printf 'LOGIN_HTTP_STATUS=%s\n' "$LOGIN_STATUS"
