// 選択肢の一覧の保存。保存と名前の変更で共通に使う
// 別の端末での変更を古い一覧で上書きしたり、使用中の選択肢を消したりしないよう、
// 確認と書き込みを1つのトランザクションで行う

use axum::{http::StatusCode, response::Json};
use chrono::Utc;
use serde_json::Value;
use sqlx::{Pool, Sqlite, SqliteConnection, Transaction};

use crate::{option_parent, option_usage, status_group, ErrorResponse};

#[derive(Debug)]
pub enum StoreError {
    Changed, // 画面が変更前に持っていた一覧が、保存済みの一覧と違う（別の端末での変更など）
    InUse,   // 消そうとした選択肢が登録済みのデータで使われている
    Database(sqlx::Error),
}

impl From<sqlx::Error> for StoreError {
    fn from(e: sqlx::Error) -> Self {
        StoreError::Database(e)
    }
}

impl StoreError {
    pub fn into_response(self) -> (StatusCode, Json<ErrorResponse>) {
        let (status, error) = match self {
            StoreError::Changed => (StatusCode::CONFLICT, "options_changed"),
            StoreError::InUse => (StatusCode::CONFLICT, "option_in_use"),
            StoreError::Database(e) => {
                eprintln!("[OptionStore] Database error: {}", e);
                (StatusCode::INTERNAL_SERVER_ERROR, "Database error")
            }
        };
        (status, Json(ErrorResponse { error: error.to_string() }))
    }
}

pub struct OptionList {
    pub stay: bool,                // 保存先がstay_select_optionsか
    pub option_type: String,       // categories, STATUS など
    pub options: Vec<Value>,       // 保存する一覧
    pub sort_order: Option<String>, // Noneなら保存済みの設定のまま（宿泊には保存先が無い）
    // 画面が変更前に持っていた一覧。Noneは、これを送らない古いアプリからの保存で、一覧の照合はしない
    pub previous: Option<Vec<Value>>,
    pub renamed: Option<(String, String)>, // 名前の変更なら、変更前と変更後の名前
}

// 確認してから書き込むまでの間に他の保存が入らないよう、最初に書き込みのロックを取る
pub async fn begin(pool: &Pool<Sqlite>) -> Result<Transaction<'static, Sqlite>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE select_options SET id = id WHERE 0").execute(&mut *tx).await?;
    Ok(tx)
}

pub fn labels(options: &[Value]) -> Vec<&str> {
    options.iter().filter_map(|o| o["label"].as_str()).collect()
}

// 画面が持っていた一覧が、保存済みの一覧と同じ内容か。並び順の違いは問わない
// 保存済みの一覧に無い色と枠は、画面が読み込み時に補うため比べない。親とグループ名は補わないため、常に比べる
fn is_same_list(saved: &[Value], previous: &[Value]) -> bool {
    fn find<'a>(list: &'a [Value], option: &Value) -> Option<&'a Value> {
        list.iter().find(|o| o["label"] == option["label"])
    }
    fn text<'a>(option: &'a Value, key: &str) -> Option<&'a str> {
        option[key].as_str().filter(|v| !v.is_empty())
    }
    previous.iter().all(|option| find(saved, option).is_some())
        && saved.iter().all(|option| {
            find(previous, option).is_some_and(|known| {
                ["color", "group"].iter().all(|key| {
                    let value = text(option, key);
                    value.is_none() || value == text(known, key)
                }) && option_parent::is_same(option, known)
            })
        })
}

pub async fn write(conn: &mut SqliteConnection, user_id: i64, mut list: OptionList) -> Result<(), StoreError> {
    let (select_sql, update_sql, insert_sql) = if list.stay {
        (
            "SELECT options_json FROM stay_select_options WHERE user_id = ? AND option_type = ?",
            "UPDATE stay_select_options SET options_json = ?1, updated_at = ?2 WHERE user_id = ?3 AND option_type = ?4",
            "INSERT INTO stay_select_options (options_json, updated_at, user_id, option_type, created_at) VALUES (?1, ?2, ?3, ?4, ?2)",
        )
    } else {
        (
            "SELECT options_json FROM select_options WHERE user_id = ? AND option_type = ?",
            "UPDATE select_options SET options_json = ?1, updated_at = ?2, sort_order = COALESCE(?5, sort_order) WHERE user_id = ?3 AND option_type = ?4",
            "INSERT INTO select_options (options_json, updated_at, user_id, option_type, created_at, sort_order) VALUES (?1, ?2, ?3, ?4, ?2, COALESCE(?5, 'custom'))",
        )
    };
    let saved: Option<(String,)> = sqlx::query_as(select_sql)
        .bind(user_id)
        .bind(&list.option_type)
        .fetch_optional(&mut *conn)
        .await?;
    let exists = saved.is_some();
    let saved: Vec<Value> = saved
        .and_then(|(json,)| serde_json::from_str(&json).ok())
        .unwrap_or_default();

    if let (false, "targets", Some(previous)) = (list.stay, list.option_type.as_str(), &mut list.previous) {
        let renamed = list.renamed.as_ref().map(|(from, to)| (from.as_str(), to.as_str()));
        if exists {
            option_parent::restore_saved(&mut list.options, previous, &saved, renamed);
        }
        if let Some((from, to)) = renamed {
            option_parent::rename(&mut list.options, previous, from, to);
        }
    }
    if let Some(previous) = &list.previous {
        if exists && !is_same_list(&saved, previous) {
            return Err(StoreError::Changed);
        }
    }
    // 使用中の選択肢は、古いアプリからの保存でも消させない
    // 一覧が未保存（画面がデフォルトを表示していた場合）なら、画面が持っていた一覧を基準にする
    let before = list.previous.as_deref().unwrap_or(&saved);
    let kept = labels(&list.options);
    let dropped: Vec<&str> = labels(before).into_iter().filter(|l| !kept.contains(l)).collect();
    let column = if list.stay {
        format!("stay_{}", list.option_type.to_lowercase())
    } else {
        list.option_type.clone()
    };
    if !dropped.is_empty() && option_usage::any_in_use(&mut *conn, user_id, &column, &dropped, &kept).await? {
        return Err(StoreError::InUse);
    }
    if matches!((list.stay, list.option_type.as_str()), (false, "statuses") | (true, "STATUS")) {
        status_group::keep_saved_groups(&mut list.options, &saved);
    }
    if !list.stay && list.option_type == "targets" {
        if list.previous.is_none() {
            option_parent::keep_saved(&mut list.options, &saved);
        }
        option_parent::normalize(&mut list.options);
    }

    let mut query = sqlx::query(if exists { update_sql } else { insert_sql })
        .bind(Value::from(list.options).to_string())
        .bind(Utc::now().to_rfc3339())
        .bind(user_id)
        .bind(list.option_type);
    if !list.stay {
        query = query.bind(list.sort_order);
    }
    query.execute(&mut *conn).await?;
    Ok(())
}

pub async fn save(pool: &Pool<Sqlite>, user_id: i64, list: OptionList) -> Result<(), StoreError> {
    let mut tx = begin(pool).await?;
    write(&mut tx, user_id, list).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    fn list(stay: bool, option_type: &str, names: &[&str], previous: Option<&[&str]>) -> OptionList {
        let options = |names: &[&str]| names.iter().map(|n| json!({ "label": n })).collect::<Vec<_>>();
        OptionList {
            stay,
            option_type: option_type.to_string(),
            options: options(names),
            sort_order: None,
            previous: previous.map(options),
            renamed: None,
        }
    }

    #[test]
    fn ignores_only_colors_and_groups_missing_from_the_saved_list() {
        let saved = [json!({"label":"A","color":"#111","group":"canceled"}), json!({"label":"Keep"})];
        let same = [json!({"label":"Keep","color":"#222","group":"booked"}), json!({"label":"A","color":"#111","group":"canceled"})];
        assert!(is_same_list(&saved, &same));
        for (key, value) in [("color", "#999"), ("group", "done")] {
            let mut stale = same.clone();
            stale[1][key] = json!(value);
            assert!(!is_same_list(&saved, &stale));
            // 別の端末で付けた色や枠を、画面が知らない場合
            stale[1].as_object_mut().unwrap().remove(key);
            assert!(!is_same_list(&saved, &stale));
        }
    }

    #[tokio::test]
    async fn rejects_stale_lists_and_removal_of_used_options() {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE schedules (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, start TEXT, category TEXT)",
            "CREATE TABLE stays (id INTEGER PRIMARY KEY, schedule_id INTEGER, check_in TEXT, status TEXT)",
            "CREATE TABLE select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, sort_order TEXT, created_at TEXT, updated_at TEXT)",
            "CREATE TABLE stay_select_options (id INTEGER PRIMARY KEY, user_id INTEGER, option_type TEXT, options_json TEXT, created_at TEXT, updated_at TEXT)",
            "INSERT INTO schedules VALUES (1, 1, NULL, NULL, 'A')",
            "INSERT INTO stays VALUES (1, 1, NULL, '中止')",
            r#"INSERT INTO select_options VALUES (1, 1, 'categories', '[{"label":"A"},{"label":"B"}]', 'kana', NULL, NULL)"#,
            r#"INSERT INTO stay_select_options VALUES (1, 1, 'STATUS', '[{"label":"中止","group":"canceled"}]', NULL, NULL)"#,
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        let saved = |sql: &'static str| { let pool = pool.clone(); async move { sqlx::query_scalar::<_, String>(sql).fetch_one(&pool).await.unwrap() } };
        let categories = "SELECT options_json || sort_order FROM select_options WHERE option_type = 'categories'";

        // 古い一覧（別の端末で追加されたBを知らない、統合で消えたOが残っている）を元にした保存と、
        // 使用中のAの削除は拒否し、何も変えない
        let stale = save(&pool, 1, list(false, "categories", &["A", "C"], Some(&["A"]))).await;
        assert!(matches!(stale, Err(StoreError::Changed)));
        let stale = save(&pool, 1, list(false, "categories", &["A", "B", "O"], Some(&["A", "B", "O"]))).await;
        assert!(matches!(stale, Err(StoreError::Changed)));
        let used = save(&pool, 1, list(false, "categories", &["B"], Some(&["A", "B"]))).await;
        assert!(matches!(used, Err(StoreError::InUse)));
        let mut stay = list(true, "STATUS", &[], None);
        stay.previous = Some(vec![json!({"label": "中止", "group": "canceled"})]);
        let used = save(&pool, 1, stay).await;
        assert!(matches!(used, Err(StoreError::InUse)));
        assert_eq!(saved(categories).await, r#"[{"label":"A"},{"label":"B"}]kana"#);

        // 空白だけが違う選択肢が残る場合も、使用中のほうは消せず、未使用のほうは消せる
        sqlx::query(r#"UPDATE select_options SET options_json = '[{"label":"A"},{"label":" A "},{"label":"B"}]'"#).execute(&pool).await.unwrap();
        let used = save(&pool, 1, list(false, "categories", &[" A ", "B"], Some(&["A", " A ", "B"]))).await;
        assert!(matches!(used, Err(StoreError::InUse)));
        save(&pool, 1, list(false, "categories", &["A", "B"], Some(&["A", " A ", "B"]))).await.unwrap();

        // 未使用のBは消せる。並び順の設定は維持する
        save(&pool, 1, list(false, "categories", &["A", "C"], Some(&["B", "A"]))).await.unwrap();
        assert_eq!(saved(categories).await, r#"[{"label":"A"},{"label":"C"}]kana"#);
        // previousを送らない古いアプリは一覧を照合せずに保存でき、枠は補われる。使用中の選択肢は消せない
        let used = save(&pool, 1, list(false, "categories", &["D"], None)).await;
        assert!(matches!(used, Err(StoreError::InUse)));
        save(&pool, 1, list(false, "categories", &["A", "D"], None)).await.unwrap();
        assert_eq!(saved(categories).await, r#"[{"label":"A"},{"label":"D"}]kana"#);
        save(&pool, 1, list(true, "STATUS", &["中止", "Keep"], None)).await.unwrap();
        assert_eq!(
            saved("SELECT options_json FROM stay_select_options").await,
            r#"[{"group":"canceled","label":"中止"},{"label":"Keep"}]"#
        );
        // 出演者の親は、別の端末で変わっていれば拒否する。previousを送らない古いアプリの保存では補い、
        // 親を消した場合は子から外す
        let targets = |options: serde_json::Value, previous: Option<serde_json::Value>| {
            let mut l = list(false, "targets", &[], None);
            l.options = options.as_array().unwrap().clone();
            l.previous = previous.map(|p| p.as_array().unwrap().clone());
            l
        };
        let grouped = json!([{"groupName":"G","label":"P"},{"label":"C","parent":"P"}]);
        let flat = json!([{"label":"P"},{"label":"C"}]);
        let targets_sql = "SELECT options_json FROM select_options WHERE option_type = 'targets'";
        sqlx::query("ALTER TABLE schedules ADD COLUMN target TEXT").execute(&pool).await.unwrap();
        sqlx::query("ALTER TABLE schedules ADD COLUMN lineup TEXT").execute(&pool).await.unwrap();
        save(&pool, 1, targets(grouped.clone(), Some(json!([])))).await.unwrap();
        let stale = save(&pool, 1, targets(flat.clone(), Some(flat.clone()))).await;
        assert!(matches!(stale, Err(StoreError::Changed)));
        save(&pool, 1, targets(flat.clone(), None)).await.unwrap();
        assert_eq!(saved(targets_sql).await, grouped.to_string());
        save(&pool, 1, targets(flat.clone(), Some(grouped.clone()))).await.unwrap();
        assert_eq!(saved(targets_sql).await, flat.to_string());
        let stale = save(&pool, 1, targets(grouped.clone(), Some(grouped.clone()))).await;
        assert!(matches!(stale, Err(StoreError::Changed)));
        save(&pool, 1, targets(json!([{"label":"C","parent":"P"}]), Some(flat))).await.unwrap();
        assert_eq!(saved(targets_sql).await, r#"[{"label":"C"}]"#);

        // 一覧が未保存でも、使用中の選択肢は消せない
        sqlx::query("INSERT INTO schedules (id, user_id, category) VALUES (2, 2, 'A')").execute(&pool).await.unwrap();
        let used = save(&pool, 2, list(false, "categories", &["X"], Some(&["A", "X"]))).await;
        assert!(matches!(used, Err(StoreError::InUse)));
        // 未保存なら新規作成する
        save(&pool, 2, list(false, "categories", &["X"], Some(&[]))).await.unwrap();
        assert_eq!(saved("SELECT sort_order FROM select_options WHERE user_id = 2").await, "custom");
    }
}
