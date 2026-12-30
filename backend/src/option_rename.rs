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

use crate::{
    option_store::{self, OptionList, StoreError},
    option_usage::refers_to,
    AuthenticatedUser, ErrorResponse,
};

#[derive(Debug, Deserialize)]
pub struct RenameRequest {
    from: String,
    to: String,
    options: Vec<serde_json::Value>, // 変更後の選択肢一覧
    previous: Vec<serde_json::Value>, // 画面が変更前に持っていた選択肢一覧
}

#[derive(Debug, Serialize)]
pub struct RenameResponse {
    updated: u64, // 名前を書き換えたデータの件数（出演者とお目当ては別々に数える）
}

struct Column {
    stay: bool, // 選択肢の保存先がstay_select_optionsか
    option_type: &'static str,
    table: &'static str,
    field: &'static str, // 値の列（SQLにそのまま埋め込む）
}

fn column(name: &str) -> Option<Column> {
    let (stay, option_type, table, field) = match name {
        "categories" => (false, "categories", "schedules", "category"),
        "areas" => (false, "areas", "schedules", "area"),
        "sellers" => (false, "sellers", "schedules", "seller"),
        "statuses" => (false, "statuses", "schedules", "status"),
        "groups" => (false, "groups", "schedules", "\"group\""),
        // 出演者（lineup）はカンマ区切りのため、別途書き換える
        "targets" => (false, "targets", "schedules", "target"),
        "transportations" => (false, "transportations", "traffics", "transportation"),
        "stay_website" => (true, "WEBSITE", "stays", "website"),
        "stay_status" => (true, "STATUS", "stays", "status"),
        _ => return None,
    };
    Some(Column { stay, option_type, table, field })
}

// カンマ区切りの中の名前を置き換える。変更が無ければNone
// 置き換え後に同じ名前が重複する場合は1つにまとめる。othersは名前を変えない選択肢
fn rename_in_list(list: &str, from: &str, to: &str, others: &[&str]) -> Option<String> {
    let names: Vec<&str> = list.split(',').map(str::trim).filter(|v| !v.is_empty()).collect();
    if !names.iter().any(|name| refers_to(name, from, others)) {
        return None;
    }
    let mut result: Vec<&str> = Vec::with_capacity(names.len());
    for name in names {
        let name = if refers_to(name, from, others) { to } else { name };
        if name != to || !result.contains(&to) {
            result.push(name);
        }
    }
    Some(result.join(", "))
}

fn validate(name: &str, from: &str, to: &str, options: &[serde_json::Value]) -> Result<(), &'static str> {
    let has = |label: &str| options.iter().any(|o| o["label"].as_str() == Some(label));
    if from.trim().is_empty() || to.is_empty() || from == to {
        return Err("Invalid option name");
    }
    if !has(to) || has(from) {
        return Err("Options do not match the rename");
    }
    if name == "targets" && to.contains(',') {
        return Err("Option name must not contain a comma");
    }
    Ok(())
}

async fn rename(
    pool: &Pool<Sqlite>,
    user_id: i64,
    name: &str,
    from: &str,
    to: &str,
    options: Vec<serde_json::Value>,
    previous: Vec<serde_json::Value>,
) -> Result<u64, StoreError> {
    let Some(column) = column(name) else {
        return Ok(0);
    };
    let now = Utc::now().to_rfc3339();
    let mut tx = option_store::begin(pool).await?;

    let mut fields = vec![column.field];
    if name == "targets" {
        fields.push("lineup");
    }
    let owner = if column.table == "schedules" {
        "user_id = ?"
    } else {
        "schedule_id IN (SELECT id FROM schedules WHERE user_id = ?)"
    };
    let others: Vec<&str> = option_store::labels(&previous).into_iter().filter(|l| *l != from).collect();
    let mut updated = 0;
    for field in fields {
        let table = column.table;
        let rows: Vec<(i64, String)> = sqlx::query_as(&format!(
            "SELECT id, {field} FROM {table} WHERE {owner} AND {field} IS NOT NULL"
        ))
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
        let update_sql = format!("UPDATE {table} SET {field} = ?, updated_at = ? WHERE id = ?");
        for (id, value) in rows {
            let renamed = if field == "lineup" {
                rename_in_list(&value, from, to, &others)
            } else {
                refers_to(&value, from, &others).then(|| to.to_string())
            };
            if let Some(renamed) = renamed {
                sqlx::query(&update_sql).bind(renamed).bind(&now).bind(id).execute(&mut *tx).await?;
                updated += 1;
            }
        }
    }

    let list = OptionList {
        stay: column.stay,
        option_type: column.option_type.to_string(),
        options,
        sort_order: None,
        previous: Some(previous),
        renamed: Some((from.to_string(), to.to_string())),
    };
    option_store::write(&mut tx, user_id, list).await?;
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
    if column(&name).is_none() {
        return Err(error(StatusCode::BAD_REQUEST, "Unknown option column"));
    }
    let (from, to) = (payload.from.as_str(), payload.to.trim()); // fromは一覧にある名前のまま使う
    validate(&name, from, to, &payload.options)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;

    let (from, to) = (from.to_string(), to.to_string());
    let updated = rename(&pool, user.user_id as i64, &name, &from, &to, payload.options, payload.previous)
        .await
        .map_err(StoreError::into_response)?;
    Ok(Json(RenameResponse { updated }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    const ALL: [&str; 9] = [
        "categories", "areas", "sellers", "statuses", "groups", "targets",
        "transportations", "stay_website", "stay_status",
    ];

    async fn pool() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE schedules (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, start TEXT, category TEXT, area TEXT, seller TEXT, status TEXT, \"group\" TEXT, target TEXT, lineup TEXT, updated_at TEXT)",
            "CREATE TABLE traffics (id INTEGER PRIMARY KEY, schedule_id INTEGER, transportation TEXT, updated_at TEXT)",
            "CREATE TABLE stays (id INTEGER PRIMARY KEY, schedule_id INTEGER, check_in TEXT, website TEXT, status TEXT, updated_at TEXT)",
            "CREATE TABLE select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, sort_order TEXT DEFAULT 'custom', created_at TEXT, updated_at TEXT)",
            "CREATE TABLE stay_select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, created_at TEXT, updated_at TEXT)",
            "INSERT INTO schedules VALUES (1, 1, NULL, NULL, '　A	', 'A', 'A', 'A', 'A', 'A', 'A, B', NULL), (2, 2, NULL, NULL, 'A', 'A', 'A', 'A', 'A', 'A', 'A, B', NULL)",
            "INSERT INTO traffics VALUES (1, 1, 'A', NULL), (2, 2, 'A', NULL)",
            "INSERT INTO stays VALUES (1, 1, NULL, 'A', 'A', NULL), (2, 2, NULL, 'A', 'A', NULL)",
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
            let updated = rename(&pool, 1, name, "A", "Z", vec![json!({"label": "Z"})], vec![]).await.unwrap();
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
        assert_eq!((json.as_str(), sort.as_str()), (r#"[{"label":"Z"}]"#, "kana"));
        let (live, stay): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM select_options), (SELECT COUNT(*) FROM stay_select_options)",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!((live, stay), (7, 2));
    }

    #[tokio::test]
    async fn keeps_children_when_the_parent_is_renamed() {
        let pool = pool().await;
        let previous = vec![json!({"label": "A"}), json!({"label": "B", "parent": "A"})];
        // 親子関係を知らない古いアプリは、子の参照を変えずに送ってくる
        let options = vec![json!({"label": "Z"}), json!({"label": "B", "parent": "A"})];
        rename(&pool, 1, "targets", "A", "Z", options, previous).await.unwrap();
        let (json,): (String,) = sqlx::query_as("SELECT options_json FROM select_options WHERE option_type = 'targets'")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(json, r#"[{"label":"Z"},{"label":"B","parent":"Z"}]"#);
    }

    #[tokio::test]
    async fn accepts_the_next_save_from_an_app_that_keeps_old_parents() {
        let pool = pool().await;
        sqlx::query("DELETE FROM schedules").execute(&pool).await.unwrap(); // 使用中の選択肢を無くす
        let list = |options: serde_json::Value| options.as_array().unwrap().clone();
        let saved = || async {
            let json: String = sqlx::query_scalar("SELECT options_json FROM select_options WHERE option_type = 'targets'")
                .fetch_one(&pool).await.unwrap();
            serde_json::from_str::<serde_json::Value>(&json).unwrap()
        };
        let save = |options: &serde_json::Value, previous: &serde_json::Value| {
            option_store::save(&pool, 1, OptionList {
                stay: false,
                option_type: "targets".to_string(),
                options: list(options.clone()),
                sort_order: None,
                previous: Some(list(previous.clone())),
                renamed: None,
            })
        };
        let first = json!([{"label":"A","groupName":"G"},{"label":"B","parent":"A"},{"label":"C","parent":"B"}]);
        save(&first, &json!([])).await.unwrap();

        // 古いアプリの画面には、直す前の親（A）が残り続ける。続けて名前を変えても、グループは保たれる
        let z = json!([{"label":"Z","groupName":"G"},{"label":"B","parent":"A"},{"label":"C","parent":"B"}]);
        rename(&pool, 1, "targets", "A", "Z", list(z.clone()), list(first)).await.unwrap();
        let y = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"A"},{"label":"C","parent":"B"}]);
        rename(&pool, 1, "targets", "Z", "Y", list(y.clone()), list(z)).await.unwrap();
        let expected = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"},{"label":"C","parent":"B"}]);
        assert_eq!(saved().await, expected);
        save(&y, &y).await.unwrap();
        assert_eq!(saved().await, expected);

        // 別の端末での変更は拒否する。名前を変えた親の、孫の親が変わった場合も含む
        let moved = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"},{"label":"C","parent":"Y"}]);
        save(&moved, &expected).await.unwrap();
        assert!(matches!(save(&y, &y).await, Err(StoreError::Changed)));
        let without_y = json!([{"label":"B","parent":"A"},{"label":"C","parent":"B"}]);
        assert!(matches!(save(&without_y, &y).await, Err(StoreError::Changed)));
        assert_eq!(saved().await, moved);
        let added = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"},{"label":"C","parent":"Y"},{"label":"D"}]);
        save(&added, &moved).await.unwrap();
        assert!(matches!(save(&y, &y).await, Err(StoreError::Changed)));
        save(&moved, &added).await.unwrap();

        // 古い親が残っていても、関係のない選択肢の親が別の端末で変わっていれば拒否する
        let known = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"A"},{"label":"C","parent":"P"},{"label":"P"}]);
        let base = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"},{"label":"C","parent":"P"},{"label":"P"}]);
        save(&base, &moved).await.unwrap();
        save(&known, &known).await.unwrap();
        assert_eq!(saved().await, base);
        let other = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"},{"label":"C","parent":"Y"},{"label":"P"}]);
        save(&other, &base).await.unwrap();
        let without_y = json!([{"label":"B","parent":"A"},{"label":"C","parent":"P"},{"label":"P"}]);
        assert!(matches!(save(&without_y, &known).await, Err(StoreError::Changed)));
        assert_eq!(saved().await, other);
        save(&moved, &other).await.unwrap();

        // 孫にまとめたあとも、続けて保存できる
        let deep = json!([{"label":"P"},{"label":"Q","parent":"P","groupName":"H"},{"label":"R","parent":"Q"}]);
        save(&deep, &moved).await.unwrap();
        let merged = json!([{"label":"Q","parent":"P","groupName":"H"},{"label":"R","parent":"Q"}]);
        rename(&pool, 1, "targets", "P", "R", list(merged.clone()), list(deep)).await.unwrap();
        save(&merged, &merged).await.unwrap();
        assert_eq!(saved().await, json!([{"label":"Q","parent":"R"},{"label":"R"}]));
        // 別のグループの子にまとめ、4段目になった選択肢が外れたあとも同じ
        let wide = json!([{"label":"W"},{"label":"X","parent":"W"},{"label":"P"},{"label":"Q","parent":"P","groupName":"H"},{"label":"R","parent":"Q"}]);
        save(&wide, &json!([{"label":"Q","parent":"R"},{"label":"R"}])).await.unwrap();
        let merged = json!([{"label":"W"},{"label":"X","parent":"W"},{"label":"Q","parent":"P","groupName":"H"},{"label":"R","parent":"Q"}]);
        rename(&pool, 1, "targets", "P", "X", list(merged.clone()), list(wide)).await.unwrap();
        save(&merged, &merged).await.unwrap();
        let expected = json!([{"label":"W"},{"label":"X","parent":"W"},{"label":"Q","parent":"X"},{"label":"R"}]);
        assert_eq!(saved().await, expected);
        let y = json!([{"label":"Y","groupName":"G"},{"label":"B","parent":"Y"}]);
        save(&y, &expected).await.unwrap();

        // 子をすべて消したあと、使われなくなったグループ名が画面に残っていても保存できる
        let alone = json!([{"label":"Y","groupName":"G"}]);
        save(&alone, &y).await.unwrap();
        save(&alone, &alone).await.unwrap();
        assert_eq!(saved().await, json!([{"label":"Y"}]));
    }

    #[tokio::test]
    async fn rolls_back_data_when_options_cannot_be_saved() {
        let pool = pool().await;
        sqlx::query("DROP TABLE stay_select_options").execute(&pool).await.unwrap();
        assert!(rename(&pool, 1, "stay_website", "A", "Z", vec![], vec![]).await.is_err());
        let (website,): (String,) = sqlx::query_as("SELECT website FROM stays WHERE id = 1")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(website, "A");
    }

    #[tokio::test]
    async fn rejects_renames_from_a_stale_list() {
        let pool = pool().await;
        // 別の端末で B → Y に変更済みの一覧に、古い [A, B] を元にした変更を送る
        sqlx::query(r#"UPDATE select_options SET options_json = '[{"label":"A"},{"label":"Y"}]'"#).execute(&pool).await.unwrap();
        let stale = vec![json!({"label": "X"}), json!({"label": "B"})];
        let result = rename(&pool, 1, "categories", "A", "X", stale, vec![json!({"label": "A"}), json!({"label": "B"})]).await;
        assert!(matches!(result, Err(StoreError::Changed)));
        let (category,): (String,) = sqlx::query_as("SELECT category FROM schedules WHERE id = 1")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(category, "　A\t");
        // 別の端末で B を A に統合済みの一覧に、古い [A, B] を元にした変更を送っても B は復活しない
        sqlx::query(r#"UPDATE select_options SET options_json = '[{"label":"A"}]'"#).execute(&pool).await.unwrap();
        let stale = vec![json!({"label": "X"}), json!({"label": "B"})];
        let result = rename(&pool, 1, "categories", "A", "X", stale, vec![json!({"label": "A"}), json!({"label": "B"})]).await;
        assert!(matches!(result, Err(StoreError::Changed)));
        sqlx::query(r#"UPDATE select_options SET options_json = '[{"label":"A"},{"label":"Y"}]'"#).execute(&pool).await.unwrap();

        let fresh = vec![json!({"label": "X"}), json!({"label": "Y"})];
        assert_eq!(rename(&pool, 1, "categories", "A", "X", fresh, vec![json!({"label": "A"}), json!({"label": "Y"})]).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn keeps_data_of_another_option_that_differs_only_in_spaces() {
        let pool = pool().await;
        sqlx::query("INSERT INTO schedules (id, user_id, status, lineup) VALUES (3, 1, ' A ', 'A, B')").execute(&pool).await.unwrap();
        let select = "SELECT group_concat(status, '|') FROM (SELECT status FROM schedules WHERE user_id = 1 ORDER BY id)";
        let options = |names: &[&str]| names.iter().map(|n| json!({ "label": n })).collect::<Vec<_>>();
        // 「A」の変更は「 A 」を使うデータに及ばない
        let updated = rename(&pool, 1, "statuses", "A", "Z", options(&["Z", " A "]), options(&["A", " A "])).await.unwrap();
        assert_eq!(updated, 1);
        assert_eq!(sqlx::query_scalar::<_, String>(select).fetch_one(&pool).await.unwrap(), "Z| A ");
        // 「 A 」も変更でき、空白の無い名前に直せる
        let updated = rename(&pool, 1, "statuses", " A ", "A", options(&["Z", "A"]), options(&["Z", " A "])).await.unwrap();
        assert_eq!(updated, 1);
        assert_eq!(sqlx::query_scalar::<_, String>(select).fetch_one(&pool).await.unwrap(), "Z|A");
        // 出演者のカンマ区切りの「A」は、完全に一致する「A」を指す
        assert_eq!(rename_in_list("A, B", " A ", "Z", &["A"]), None);
    }

    #[test]
    fn renames_names_inside_a_list() {
        assert_eq!(rename_in_list("A, B,C", "B", "Z", &[]).as_deref(), Some("A, Z, C"));
        assert_eq!(rename_in_list("A, B, C", "C", "A", &[]).as_deref(), Some("A, B"));
        assert_eq!(rename_in_list("AB, C", "A", "Z", &[]), None);
    }

    #[test]
    fn rejects_invalid_renames() {
        let options = [serde_json::json!({"label": "Z"})];
        assert!(validate("categories", "A", "Z", &options).is_ok());
        assert!(validate("categories", "A", "Y", &options).is_err());
        let comma = [serde_json::json!({"label": "Y,Z"})];
        assert!(validate("targets", "A", "Y,Z", &comma).is_err());
        assert!(validate("categories", "A", "Y,Z", &comma).is_ok());
    }
}
