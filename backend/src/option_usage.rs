// 選択肢が登録済みのデータで何件使われているかを返すAPI
// 使用中の選択肢を削除させないための判定に使うので、一覧APIと違い
// 中止したライブや、無料プランでは表示されない過去のデータも数える

use axum::{
    extract::{Extension, Path, Query},
    http::StatusCode,
    response::Json,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};

use crate::{
    fetch_user_plan, free_plan_earliest_archive_year, has_paid_access, parse_year_prefix,
    AuthenticatedUser, ErrorResponse,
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

// (閲覧制限の判定に使う日付, 単一の値, カンマ区切りの値)
type UsageRow = (Option<String>, Option<String>, Option<String>);

// 列ごとの取得SQL。未対応の列はNone
fn usage_sql(column: &str) -> Option<&'static str> {
    Some(match column {
        "categories" => "SELECT date, category, NULL FROM schedules WHERE user_id = ?",
        "areas" => "SELECT date, area, NULL FROM schedules WHERE user_id = ?",
        "sellers" => "SELECT date, seller, NULL FROM schedules WHERE user_id = ?",
        "statuses" => "SELECT date, status, NULL FROM schedules WHERE user_id = ?",
        "groups" => "SELECT date, \"group\", NULL FROM schedules WHERE user_id = ?",
        // 出演者とお目当ては同じ選択肢を共有する
        "targets" => "SELECT date, target, lineup FROM schedules WHERE user_id = ?",
        // 交通は無料プランでも閲覧制限が無いため、日付は返さない
        "transportations" => {
            "SELECT NULL, t.transportation, NULL FROM traffics t
             INNER JOIN schedules s ON t.schedule_id = s.id WHERE s.user_id = ?"
        }
        "stay_website" => {
            "SELECT st.check_in, st.website, NULL FROM stays st
             INNER JOIN schedules s ON st.schedule_id = s.id WHERE s.user_id = ?"
        }
        "stay_status" => {
            "SELECT st.check_in, st.status, NULL FROM stays st
             INNER JOIN schedules s ON st.schedule_id = s.id WHERE s.user_id = ?"
        }
        _ => return None,
    })
}

// earliest_visible_yearがNoneの場合は閲覧制限なし（有料プラン・トライアル中）
fn count_usage(rows: &[UsageRow], label: &str, earliest_visible_year: Option<i32>) -> OptionUsage {
    let label = label.trim();
    let mut usage = OptionUsage { count: 0, hidden: 0 };
    for (date, value, list) in rows {
        let used = value.as_deref().is_some_and(|v| v.trim() == label)
            || list.as_deref().is_some_and(|l| l.split(',').any(|v| v.trim() == label));
        if !used {
            continue;
        }
        usage.count += 1;
        let year = date.as_deref().and_then(parse_year_prefix);
        if let (Some(year), Some(earliest)) = (year, earliest_visible_year) {
            if year < earliest {
                usage.hidden += 1;
            }
        }
    }
    usage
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

    let (plan, trial_started_at) = fetch_user_plan(&pool, user.user_id)
        .await
        .map_err(database_error)?;
    let earliest_visible_year = if has_paid_access(&plan, trial_started_at.as_deref()) {
        None
    } else {
        Some(free_plan_earliest_archive_year(Utc::now()))
    };

    Ok(Json(count_usage(&rows, &query.label, earliest_visible_year)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(date: Option<&str>, value: Option<&str>, list: Option<&str>) -> UsageRow {
        (
            date.map(str::to_string),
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
        assert_eq!(count_usage(&rows, "フェス", Some(2025)), OptionUsage { count: 3, hidden: 1 });
        assert_eq!(count_usage(&rows, "フェス", None), OptionUsage { count: 3, hidden: 0 });
        assert_eq!(count_usage(&rows, "対バン", Some(2025)), OptionUsage { count: 0, hidden: 0 });
    }

    #[test]
    fn counts_lineup_and_target_once_per_row_without_partial_match() {
        let rows = [
            row(None, Some("A"), Some("A, B")),
            row(None, None, Some("AB")),
            row(None, Some("B"), None),
        ];
        assert_eq!(count_usage(&rows, "A", None).count, 1);
        assert_eq!(count_usage(&rows, "B", None).count, 2);
    }
}
