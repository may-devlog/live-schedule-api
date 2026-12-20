// 選択肢が登録済みのデータで何件使われているかを返すAPI
// 使用中の選択肢を削除させないための判定に使うので、一覧APIと違い
// 中止したライブや、無料プランでは表示されない過去のデータも数える

use axum::{
    extract::{Extension, Path, Query},
    http::StatusCode,
    response::Json,
};
use chrono::{Datelike, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite, SqliteConnection};

use crate::{
    fetch_user_plan, free_plan_earliest_archive_year, has_paid_access, option_store::labels, parse_year_prefix,
    schedule_datetime, AuthenticatedUser, ErrorResponse,
};

#[derive(Debug, Deserialize)]
pub struct OptionUsageQuery {
    label: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct OptionUsage {
    count: usize,  // 使用している件数（hiddenを含む）
    hidden: usize, // うち、無料プランの制限で本人に表示されていない件数
}

// (閲覧制限の判定に使う日付, 開始時刻, 単一の値, カンマ区切りの値)
type UsageRow = (Option<String>, Option<String>, Option<String>, Option<String>);

// 列ごとの取得SQL。未対応の列はNone
fn usage_sql(column: &str) -> Option<&'static str> {
    Some(match column {
        "categories" => "SELECT date, start, category, NULL FROM schedules WHERE user_id = ?",
        "areas" => "SELECT date, start, area, NULL FROM schedules WHERE user_id = ?",
        "sellers" => "SELECT date, start, seller, NULL FROM schedules WHERE user_id = ?",
        "statuses" => "SELECT date, start, status, NULL FROM schedules WHERE user_id = ?",
        "groups" => "SELECT date, start, \"group\", NULL FROM schedules WHERE user_id = ?",
        // 出演者とお目当ては同じ選択肢を共有する
        "targets" => "SELECT date, start, target, lineup FROM schedules WHERE user_id = ?",
        // 交通は無料プランでも閲覧制限が無いため、日付は返さない
        "transportations" => {
            "SELECT NULL, NULL, t.transportation, NULL FROM traffics t
             INNER JOIN schedules s ON t.schedule_id = s.id WHERE s.user_id = ?"
        }
        "stay_website" => {
            "SELECT st.check_in, NULL, st.website, NULL FROM stays st
             INNER JOIN schedules s ON st.schedule_id = s.id WHERE s.user_id = ?"
        }
        "stay_status" => {
            "SELECT st.check_in, NULL, st.status, NULL FROM stays st
             INNER JOIN schedules s ON st.schedule_id = s.id WHERE s.user_id = ?"
        }
        _ => return None,
    })
}

// 登録済みの値が、選択肢labelを指しているか。前後の空白（全角を含む）の違いは無視する
// ただし、空白だけが違う別の選択肢（others）と完全に一致する値は、そちらを指すとみなす
pub fn refers_to(value: &str, label: &str, others: &[&str]) -> bool {
    value == label || (value.trim() == label.trim() && !others.contains(&value))
}

fn uses(row: &UsageRow, label: &str, others: &[&str]) -> bool {
    let (_, _, value, list) = row;
    value.as_deref().is_some_and(|v| refers_to(v, label, others))
        || list.as_deref().is_some_and(|l| l.split(',').any(|v| refers_to(v.trim(), label, others)))
}

// 一覧APIの閲覧制限と同じ方法で求めた年。制限の対象外ならNone
fn visible_year(column: &str, row: &UsageRow) -> Option<i32> {
    let date = row.0.as_deref()?;
    if column.starts_with("stay_") {
        parse_year_prefix(date)
    } else {
        Some(schedule_datetime(Some(date), row.1.as_deref()).year())
    }
}

// 一覧から消すlabelsのどれかが、登録済みのデータで使われているか。keptは一覧に残る選択肢
// どちらも空白を除かずに渡すこと。未対応の列はfalse
pub async fn any_in_use(
    conn: &mut SqliteConnection,
    user_id: i64,
    column: &str,
    labels: &[&str],
    kept: &[&str],
) -> Result<bool, sqlx::Error> {
    let Some(sql) = usage_sql(column) else {
        return Ok(false);
    };
    let rows: Vec<UsageRow> = sqlx::query_as(sql).bind(user_id).fetch_all(conn).await?;
    Ok(rows.iter().any(|row| labels.iter().any(|label| uses(row, label, kept))))
}

// earliest_visible_yearがNoneの場合は閲覧制限なし（有料プラン・トライアル中）
// othersは一覧にある他の選択肢
fn count_usage(column: &str, rows: &[UsageRow], label: &str, others: &[&str], earliest_visible_year: Option<i32>) -> OptionUsage {
    let mut usage = OptionUsage { count: 0, hidden: 0 };
    for row in rows {
        if !uses(row, label, others) {
            continue;
        }
        usage.count += 1;
        if let (Some(year), Some(earliest)) = (visible_year(column, row), earliest_visible_year) {
            if year < earliest {
                usage.hidden += 1;
            }
        }
    }
    usage
}

// 保存済みの一覧にある、label以外の選択肢
async fn other_labels(
    pool: &Pool<Sqlite>,
    user_id: i64,
    column: &str,
    label: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let (sql, option_type) = match column.strip_prefix("stay_") {
        Some(name) => (
            "SELECT options_json FROM stay_select_options WHERE user_id = ? AND option_type = ?",
            name.to_uppercase(),
        ),
        None => (
            "SELECT options_json FROM select_options WHERE user_id = ? AND option_type = ?",
            column.to_string(),
        ),
    };
    let json: Option<String> = sqlx::query_scalar(sql)
        .bind(user_id)
        .bind(option_type)
        .fetch_optional(pool)
        .await?;
    let options: Vec<serde_json::Value> = json
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
    Ok(labels(&options).into_iter().filter(|l| *l != label).map(str::to_string).collect())
}

fn database_error(e: sqlx::Error) -> (StatusCode, Json<ErrorResponse>) {
    eprintln!("[OptionUsage] Database error: {}", e);
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(ErrorResponse {
            error: "Database error".to_string(),
        }),
    )
}

// GET /option-usage/:column?label=...
pub async fn get_option_usage(
    user: AuthenticatedUser,
    Path(column): Path<String>,
    Query(query): Query<OptionUsageQuery>,
    Extension(pool): Extension<Pool<Sqlite>>,
) -> Result<Json<OptionUsage>, (StatusCode, Json<ErrorResponse>)> {
    let sql = usage_sql(&column).ok_or_else(|| {
        (
            StatusCode::BAD_REQUEST,
            Json(ErrorResponse {
                error: "Unknown option column".to_string(),
            }),
        )
    })?;
    let rows: Vec<UsageRow> = sqlx::query_as(sql)
        .bind(user.user_id as i64)
        .fetch_all(&pool)
        .await
        .map_err(database_error)?;

    let others = other_labels(&pool, user.user_id as i64, &column, &query.label)
        .await
        .map_err(database_error)?;
    let others: Vec<&str> = others.iter().map(String::as_str).collect();

    let (plan, trial_started_at) = fetch_user_plan(&pool, user.user_id)
        .await
        .map_err(database_error)?;
    let earliest_visible_year = if has_paid_access(&plan, trial_started_at.as_deref()) {
        None
    } else {
        Some(free_plan_earliest_archive_year(Utc::now()))
    };

    Ok(Json(count_usage(&column, &rows, &query.label, &others, earliest_visible_year)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(date: Option<&str>, value: Option<&str>, list: Option<&str>) -> UsageRow {
        (
            date.map(str::to_string),
            None,
            value.map(str::to_string),
            list.map(str::to_string),
        )
    }

    #[test]
    fn counts_hidden_old_rows_only_when_archive_is_limited() {
        let rows = [
            row(Some("2020-05-01"), Some("フェス"), None),
            row(Some("2026-05-01"), Some("フェス"), None),
            row(None, Some("フェス"), None),
            row(Some("2026-05-01"), Some("舞台"), None),
        ];
        assert_eq!(count_usage("categories", &rows, "フェス", &[], Some(2025)), OptionUsage { count: 3, hidden: 1 });
        assert_eq!(count_usage("categories", &rows, "フェス", &[], None), OptionUsage { count: 3, hidden: 0 });
        assert_eq!(count_usage("categories", &rows, " フェス　", &[], None).count, 3);
        assert_eq!(count_usage("categories", &rows, "対バン", &[], Some(2025)), OptionUsage { count: 0, hidden: 0 });
    }

    #[test]
    fn treats_unreadable_schedule_dates_as_visible_like_the_list() {
        let mut bad_start = row(Some("2020-05-01"), Some("A"), None);
        bad_start.1 = Some("未定".to_string());
        let rows = [row(Some("2000-invalid"), Some("A"), None), bad_start];
        assert_eq!(count_usage("categories", &rows, "A", &[], Some(2025)), OptionUsage { count: 2, hidden: 0 });
        // 宿泊の一覧は先頭4文字だけで年を判断する
        assert_eq!(count_usage("stay_status", &rows, "A", &[], Some(2025)).hidden, 2);
    }

    #[test]
    fn prefers_exact_option_when_only_spaces_differ() {
        assert!(refers_to("X　", "X", &[]));
        assert!(refers_to(" X ", " X ", &["X"]));
        assert!(!refers_to(" X ", "X", &[" X "]));
        assert!(!refers_to("X", " X ", &["X"]));
    }

    #[tokio::test]
    async fn excludes_rows_that_point_to_another_saved_option() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE select_options (user_id INTEGER, option_type TEXT, options_json TEXT)",
            "CREATE TABLE stay_select_options (user_id INTEGER, option_type TEXT, options_json TEXT)",
            r#"INSERT INTO select_options VALUES (1, 'categories', '[{"label":"X"},{"label":" X "}]'), (2, 'categories', '[{"label":"Y"}]')"#,
            r#"INSERT INTO stay_select_options VALUES (1, 'STATUS', '[{"label":"Keep"},{"label":"Done"}]')"#,
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        assert_eq!(other_labels(&pool, 1, "stay_status", "Keep").await.unwrap(), ["Done"]);
        assert!(other_labels(&pool, 1, "areas", "X").await.unwrap().is_empty());
        let others = other_labels(&pool, 1, "categories", " X ").await.unwrap();
        assert_eq!(others, ["X"]);
        let rows = [row(None, Some("X"), None)];
        assert_eq!(count_usage("categories", &rows, " X ", &["X"], None).count, 0);
        assert_eq!(count_usage("categories", &rows, " X ", &[], None).count, 1);
    }

    #[test]
    fn counts_lineup_and_target_once_per_row_without_partial_match() {
        let rows = [
            row(None, Some("A"), Some("A, B")),
            row(None, None, Some("AB")),
            row(None, Some("B"), None),
        ];
        assert_eq!(count_usage("categories", &rows, "A", &[], None).count, 1);
        assert_eq!(count_usage("categories", &rows, "B", &[], None).count, 2);
    }
}
