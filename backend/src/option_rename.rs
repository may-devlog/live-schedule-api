// 選択肢の名前を変更し、登録済みのデータにも同じ変更を反映するAPI
// 選択肢の一覧とデータが食い違わないよう、1つのトランザクションで更新する

use axum::{
    extract::{Extension, Path},
    http::StatusCode,
    response::Json,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};

use crate::{AuthenticatedUser, ErrorResponse};

// 中止の判定（一覧での非表示、通知の停止など）に使っている名前
const CANCELED: &str = "Canceled";

#[derive(Debug, Deserialize)]
pub struct RenameRequest {
    from: String,
    to: String,
    options: Vec<serde_json::Value>, // 変更後の選択肢一覧
}

#[derive(Debug, Serialize)]
pub struct RenameResponse {
    updated: u64, // 名前を書き換えたデータの件数（出演者とお目当ては別々に数える）
}

struct Column {
    stay: bool, // 選択肢の保存先がstay_select_optionsか
    option_type: &'static str,
    // ?1=新しい名前 ?2=更新日時 ?3=ユーザーID ?4=古い名前
    update_sql: &'static str,
}

fn column(name: &str) -> Option<Column> {
    let (stay, option_type, update_sql) = match name {
        "categories" => (false, "categories", "UPDATE schedules SET category = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(category) = ?4"),
        "areas" => (false, "areas", "UPDATE schedules SET area = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(area) = ?4"),
        "sellers" => (false, "sellers", "UPDATE schedules SET seller = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(seller) = ?4"),
        "statuses" => (false, "statuses", "UPDATE schedules SET status = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(status) = ?4"),
        "groups" => (false, "groups", "UPDATE schedules SET \"group\" = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(\"group\") = ?4"),
        // 出演者（lineup）はカンマ区切りのため、別途書き換える
        "targets" => (false, "targets", "UPDATE schedules SET target = ?1, updated_at = ?2 WHERE user_id = ?3 AND TRIM(target) = ?4"),
        "transportations" => (false, "transportations", "UPDATE traffics SET transportation = ?1, updated_at = ?2 WHERE schedule_id IN (SELECT id FROM schedules WHERE user_id = ?3) AND TRIM(transportation) = ?4"),
        "stay_website" => (true, "WEBSITE", "UPDATE stays SET website = ?1, updated_at = ?2 WHERE schedule_id IN (SELECT id FROM schedules WHERE user_id = ?3) AND TRIM(website) = ?4"),
        "stay_status" => (true, "STATUS", "UPDATE stays SET status = ?1, updated_at = ?2 WHERE schedule_id IN (SELECT id FROM schedules WHERE user_id = ?3) AND TRIM(status) = ?4"),
        _ => return None,
    };
    Some(Column { stay, option_type, update_sql })
}

// カンマ区切りの中の名前を置き換える。変更が無ければNone
// 置き換え後に同じ名前が重複する場合は1つにまとめる
fn rename_in_list(list: &str, from: &str, to: &str) -> Option<String> {
    let names: Vec<&str> = list.split(',').map(str::trim).filter(|v| !v.is_empty()).collect();
    if !names.contains(&from) {
        return None;
    }
    let mut result: Vec<&str> = Vec::with_capacity(names.len());
    for name in names {
        let name = if name == from { to } else { name };
        if name != to || !result.contains(&to) {
            result.push(name);
        }
    }
    Some(result.join(", "))
}

fn validate(name: &str, from: &str, to: &str, options: &[serde_json::Value]) -> Result<(), &'static str> {
    let has = |label: &str| options.iter().any(|o| o["label"].as_str() == Some(label));
    if from.is_empty() || to.is_empty() || from == to {
        return Err("Invalid option name");
    }
    if !has(to) || has(from) {
        return Err("Options do not match the rename");
    }
    if name == "targets" && to.contains(',') {
        return Err("Option name must not contain a comma");
    }
    if matches!(name, "statuses" | "stay_status") && from == CANCELED {
        return Err("This status cannot be renamed");
    }
    Ok(())
}

async fn rename(
    pool: &Pool<Sqlite>,
    user_id: i64,
    name: &str,
    column: &Column,
    from: &str,
    to: &str,
    options_json: &str,
) -> Result<u64, sqlx::Error> {
    let now = Utc::now().to_rfc3339();
    let mut tx = pool.begin().await?;

    let mut updated = sqlx::query(column.update_sql)
        .bind(to)
        .bind(&now)
        .bind(user_id)
        .bind(from)
        .execute(&mut *tx)
        .await?
        .rows_affected();

    if name == "targets" {
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT id, lineup FROM schedules WHERE user_id = ? AND lineup IS NOT NULL",
        )
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
        for (id, lineup) in rows {
            if let Some(renamed) = rename_in_list(&lineup, from, to) {
                updated += sqlx::query("UPDATE schedules SET lineup = ?, updated_at = ? WHERE id = ?")
                    .bind(renamed)
                    .bind(&now)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected();
            }
        }
    }

    // 並び順の設定（sort_order）は変更しない
    let (update_sql, insert_sql) = if column.stay {
        (
            "UPDATE stay_select_options SET options_json = ?1, updated_at = ?2 WHERE user_id = ?3 AND option_type = ?4",
            "INSERT INTO stay_select_options (options_json, updated_at, user_id, option_type, created_at) VALUES (?1, ?2, ?3, ?4, ?2)",
        )
    } else {
        (
            "UPDATE select_options SET options_json = ?1, updated_at = ?2 WHERE user_id = ?3 AND option_type = ?4",
            "INSERT INTO select_options (options_json, updated_at, user_id, option_type, created_at) VALUES (?1, ?2, ?3, ?4, ?2)",
        )
    };
    for sql in [update_sql, insert_sql] {
        let affected = sqlx::query(sql)
            .bind(options_json)
            .bind(&now)
            .bind(user_id)
            .bind(column.option_type)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if affected > 0 {
            break;
        }
    }

    tx.commit().await?;
    Ok(updated)
}

// POST /option-rename/:column
pub async fn rename_option(
    user: AuthenticatedUser,
    Path(name): Path<String>,
    Extension(pool): Extension<Pool<Sqlite>>,
    Json(payload): Json<RenameRequest>,
) -> Result<Json<RenameResponse>, (StatusCode, Json<ErrorResponse>)> {
    let error = |status: StatusCode, message: &str| {
        (
            status,
            Json(ErrorResponse {
                error: message.to_string(),
            }),
        )
    };
    let column = column(&name)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Unknown option column"))?;
    let (from, to) = (payload.from.trim(), payload.to.trim());
    validate(&name, from, to, &payload.options)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    let options_json = serde_json::Value::from(payload.options.clone()).to_string();

    let updated = rename(&pool, user.user_id as i64, &name, &column, from, to, &options_json)
        .await
        .map_err(|e| {
            eprintln!("[OptionRename] Database error: {}", e);
            error(StatusCode::INTERNAL_SERVER_ERROR, "Database error")
        })?;
    Ok(Json(RenameResponse { updated }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    const ALL: [&str; 9] = [
        "categories", "areas", "sellers", "statuses", "groups", "targets",
        "transportations", "stay_website", "stay_status",
    ];

    async fn pool() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE schedules (id INTEGER PRIMARY KEY, user_id INTEGER, category TEXT, area TEXT, seller TEXT, status TEXT, \"group\" TEXT, target TEXT, lineup TEXT, updated_at TEXT)",
            "CREATE TABLE traffics (id INTEGER PRIMARY KEY, schedule_id INTEGER, transportation TEXT, updated_at TEXT)",
            "CREATE TABLE stays (id INTEGER PRIMARY KEY, schedule_id INTEGER, website TEXT, status TEXT, updated_at TEXT)",
            "CREATE TABLE select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, sort_order TEXT DEFAULT 'custom', created_at TEXT, updated_at TEXT)",
            "CREATE TABLE stay_select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, created_at TEXT, updated_at TEXT)",
            "INSERT INTO schedules VALUES (1, 1, 'A', 'A', 'A', 'A', 'A', 'A', 'A, B', NULL), (2, 2, 'A', 'A', 'A', 'A', 'A', 'A', 'A, B', NULL)",
            "INSERT INTO traffics VALUES (1, 1, 'A', NULL), (2, 2, 'A', NULL)",
            "INSERT INTO stays VALUES (1, 1, 'A', 'A', NULL), (2, 2, 'A', 'A', NULL)",
            "INSERT INTO select_options (user_id, option_type, options_json, sort_order) VALUES (1, 'categories', '[]', 'kana')",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        pool
    }

    #[tokio::test]
    async fn renames_every_column_only_for_the_owner() {
        let pool = pool().await;
        for name in ALL {
            let expected = if name == "targets" { 2 } else { 1 };
            let updated = rename(&pool, 1, name, &column(name).unwrap(), "A", "Z", "[\"new\"]").await.unwrap();
            assert_eq!(updated, expected, "{name}");
        }
        let select = "SELECT category || area || seller || s.status || \"group\" || target || lineup || transportation || website || st.status
            FROM schedules s JOIN traffics t ON t.schedule_id = s.id JOIN stays st ON st.schedule_id = s.id ORDER BY s.id";
        let rows: Vec<(String,)> = sqlx::query_as(select).fetch_all(&pool).await.unwrap();
        assert_eq!(rows[0].0, "ZZZZZZZ, BZZZ");
        assert_eq!(rows[1].0, "AAAAAAA, BAAA");

        // 保存済みの一覧は更新（並び順の設定は維持）、未保存の一覧は新規作成される
        let (json, sort): (String, String) = sqlx::query_as(
            "SELECT options_json, sort_order FROM select_options WHERE option_type = 'categories'",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!((json.as_str(), sort.as_str()), ("[\"new\"]", "kana"));
        let (live, stay): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM select_options), (SELECT COUNT(*) FROM stay_select_options)",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!((live, stay), (7, 2));
    }

    #[tokio::test]
    async fn rolls_back_data_when_options_cannot_be_saved() {
        let pool = pool().await;
        sqlx::query("DROP TABLE select_options").execute(&pool).await.unwrap();
        assert!(rename(&pool, 1, "categories", &column("categories").unwrap(), "A", "Z", "[]").await.is_err());
        let (category,): (String,) = sqlx::query_as("SELECT category FROM schedules WHERE id = 1")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(category, "A");
    }

    #[test]
    fn renames_names_inside_a_list() {
        assert_eq!(rename_in_list("A, B,C", "B", "Z").as_deref(), Some("A, Z, C"));
        assert_eq!(rename_in_list("A, B, C", "C", "A").as_deref(), Some("A, B"));
        assert_eq!(rename_in_list("AB, C", "A", "Z"), None);
    }

    #[test]
    fn rejects_invalid_renames() {
        let options = [serde_json::json!({"label": "Z"})];
        assert!(validate("categories", "A", "Z", &options).is_ok());
        assert!(validate("categories", "A", "Y", &options).is_err());
        assert!(validate("statuses", "Canceled", "Z", &options).is_err());
        assert!(validate("stay_status", "Canceled", "Z", &options).is_err());
        let comma = [serde_json::json!({"label": "Y,Z"})];
        assert!(validate("targets", "A", "Y,Z", &comma).is_err());
        assert!(validate("categories", "A", "Y,Z", &comma).is_ok());
    }
}
