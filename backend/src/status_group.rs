// ステータスの選択肢を分ける4つの枠（保留・予約済み・終了・キャンセル）の判定
// 枠は選択肢のJSONのgroupに保存する。groupが無い選択肢は名前から判断するため、既存データの移行は不要
// 「キャンセル」の枠の選択肢を使っているライブは一覧から隠し、宿泊は期限の通知を止める

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use sqlx::{Pool, Sqlite};

const GROUPS: [&str; 4] = ["pending", "booked", "done", "canceled"];
const CANCELED_LABEL: &str = "Canceled";

// 枠が保存されていれば、キャンセルの枠かどうかを返す
fn saved_canceled(option: &Value) -> Option<bool> {
    let group = option["group"].as_str().filter(|g| GROUPS.contains(g))?;
    Some(group == "canceled")
}

// ユーザーごとの「選択肢名 → キャンセルの枠か」。枠が保存されている選択肢だけを持つ
type SavedGroups = HashMap<i64, HashMap<String, bool>>;

fn parse_groups(rows: Vec<(i64, String)>) -> SavedGroups {
    let mut result = SavedGroups::new();
    for (user_id, json) in rows {
        let options: Vec<Value> = serde_json::from_str(&json).unwrap_or_default();
        let groups = result.entry(user_id).or_default();
        for option in &options {
            if let (Some(label), Some(canceled)) = (option["label"].as_str(), saved_canceled(option)) {
                groups.insert(label.trim().to_string(), canceled);
            }
        }
    }
    result
}

fn is_canceled(groups: &SavedGroups, user_id: Option<i64>, status: &str) -> bool {
    let status = status.trim();
    user_id
        .and_then(|id| groups.get(&id))
        .and_then(|g| g.get(status).copied())
        .unwrap_or(status == CANCELED_LABEL)
}

// キャンセル扱いのライブのid。user_idやscheduleのidを渡すと、その範囲だけを調べる
pub async fn canceled_schedule_ids(
    pool: &Pool<Sqlite>,
    user_id: Option<i64>,
    schedule_id: Option<i64>,
) -> Result<HashSet<i64>, sqlx::Error> {
    let groups = parse_groups(
        sqlx::query_as(
            "SELECT user_id, options_json FROM select_options
             WHERE option_type = 'statuses' AND (?1 IS NULL OR user_id = ?1)",
        )
        .bind(user_id)
        .fetch_all(pool)
        .await?,
    );
    let rows: Vec<(i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT id, user_id, status FROM schedules
         WHERE (?1 IS NULL OR user_id = ?1) AND (?2 IS NULL OR id = ?2)",
    )
    .bind(user_id)
    .bind(schedule_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, user_id, status)| is_canceled(&groups, *user_id, status))
        .map(|(id, _, _)| id)
        .collect())
}

// キャンセル扱いの宿泊のid（全ユーザー分）
pub async fn canceled_stay_ids(pool: &Pool<Sqlite>) -> Result<HashSet<i64>, sqlx::Error> {
    let groups = parse_groups(
        sqlx::query_as("SELECT user_id, options_json FROM stay_select_options WHERE option_type = 'STATUS'")
            .fetch_all(pool)
            .await?,
    );
    let rows: Vec<(i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT st.id, s.user_id, st.status FROM stays st INNER JOIN schedules s ON st.schedule_id = s.id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, user_id, status)| is_canceled(&groups, *user_id, status))
        .map(|(id, _, _)| id)
        .collect())
}

// 枠を知らない古いアプリが選択肢を保存しても枠が消えないよう、保存済みの同じ名前の選択肢から補う
pub fn keep_saved_groups(options: &mut [Value], saved_json: &str) {
    let saved: Vec<Value> = serde_json::from_str(saved_json).unwrap_or_default();
    for option in options {
        if saved_canceled(option).is_some() {
            continue;
        }
        let group = saved
            .iter()
            .find(|s| s["label"].is_string() && s["label"] == option["label"] && saved_canceled(s).is_some())
            .map(|s| s["group"].clone());
        if let (Some(group), Some(object)) = (group, option.as_object_mut()) {
            object.insert("group".to_string(), group);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE schedules (id INTEGER PRIMARY KEY, user_id INTEGER, status TEXT NOT NULL)",
            "CREATE TABLE stays (id INTEGER PRIMARY KEY, schedule_id INTEGER, status TEXT NOT NULL)",
            "CREATE TABLE select_options (user_id INTEGER, option_type TEXT, options_json TEXT)",
            "CREATE TABLE stay_select_options (user_id INTEGER, option_type TEXT, options_json TEXT)",
            // ユーザー1は枠を保存済み、2は枠の無い旧形式、3は未保存、4は壊れたJSON
            r#"INSERT INTO select_options VALUES
                (1, 'statuses', '[{"label":"中止","group":"canceled"},{"label":"Canceled","group":"booked"},{"label":"行く"}]'),
                (1, 'categories', '[{"label":"行く","group":"canceled"}]'),
                (2, 'statuses', '[{"label":"中止"},{"label":"Canceled"}]'),
                (4, 'statuses', 'broken')"#,
            r#"INSERT INTO stay_select_options VALUES (1, 'STATUS', '[{"label":"取消","group":"canceled"}]')"#,
            "INSERT INTO schedules VALUES (1,1,'中止'),(2,1,'Canceled'),(3,1,'行く'),(4,2,'中止'),
                (5,2,'Canceled'),(6,3,'Canceled'),(7,3,'Keep'),(8,4,'Canceled'),(9,NULL,'Canceled')",
            "INSERT INTO stays VALUES (1,1,'取消'),(2,1,'中止'),(3,1,'Canceled'),(4,4,'取消')",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        pool
    }

    #[tokio::test]
    async fn judges_by_saved_group_and_falls_back_to_name() {
        let pool = pool().await;
        let all = canceled_schedule_ids(&pool, None, None).await.unwrap();
        assert_eq!(all, HashSet::from([1, 5, 6, 8, 9]));
        assert_eq!(canceled_schedule_ids(&pool, Some(1), None).await.unwrap(), HashSet::from([1]));
        assert_eq!(canceled_schedule_ids(&pool, None, Some(5)).await.unwrap(), HashSet::from([5]));
        // ライブの枠は宿泊に影響しない
        assert_eq!(canceled_stay_ids(&pool).await.unwrap(), HashSet::from([1, 3]));
    }

    #[test]
    fn keeps_groups_dropped_by_old_apps() {
        let saved = r#"[{"label":"中止","group":"canceled"},{"label":"Keep"}]"#;
        let mut options = vec![json!({"label":"中止"}), json!({"label":"Keep"}), json!({"label":"新規"})];
        keep_saved_groups(&mut options, saved);
        assert_eq!(options, vec![json!({"label":"中止","group":"canceled"}), json!({"label":"Keep"}), json!({"label":"新規"})]);

        let mut moved = vec![json!({"label":"中止","group":"done"})];
        keep_saved_groups(&mut moved, saved);
        assert_eq!(moved[0]["group"], "done");
    }
}
