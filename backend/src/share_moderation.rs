use super::{
    billing_attempts::{database_error, error},
    resolve_active_share_owner, send_contact_emails, AuthenticatedUser, ErrorResponse,
    SearchSharedUserQuery,
};
use axum::{
    extract::{Extension, FromRequestParts, Path, Query, Request},
    http::{header::AUTHORIZATION, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{Pool, Sqlite};
use std::collections::HashMap;

type Db = Pool<Sqlite>;
type ApiError = (StatusCode, Json<ErrorResponse>);

pub(super) async fn init(pool: &Db) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS share_blocks (
            viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (viewer_id, blocked_id)
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS share_reports (
            id INTEGER PRIMARY KEY,
            reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            owner_share_id TEXT NOT NULL,
            content_path TEXT NOT NULL,
            reason TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )",
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn check_block(
    Extension(pool): Extension<Db>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    if !request.headers().contains_key(AUTHORIZATION) {
        return Ok(next.run(request).await);
    }
    let (mut parts, body) = request.into_parts();
    let viewer = AuthenticatedUser::from_request_parts(&mut parts, &())
        .await
        .map_err(|status| error(status, "ログインし直してください"))?;
    let path = parts.uri.path();
    let search = path == "/share/search-user";
    let query = search
        .then(|| Query::<SearchSharedUserQuery>::try_from_uri(&parts.uri).ok())
        .flatten();
    let params = if search {
        HashMap::new()
    } else {
        Path::<HashMap<String, String>>::from_request_parts(&mut parts, &())
            .await
            .map_err(|_| error(StatusCode::BAD_REQUEST, "共有IDを確認してください"))?
            .0
    };
    let share_id = query
        .as_ref()
        .map(|query| query.user_id.trim())
        .or_else(|| params.get("share_id").map(String::as_str))
        .unwrap_or_default();
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM share_blocks b JOIN users u ON u.id = b.blocked_id
            WHERE b.viewer_id = ? AND u.share_id = ?
        )",
    )
    .bind(viewer.user_id)
    .bind(share_id)
    .fetch_one(&pool)
    .await
    .map_err(database_error)?;
    if blocked {
        if search {
            return Ok(Json(json!({"found": false})).into_response());
        }
        return Err(error(
            StatusCode::NOT_FOUND,
            "ブロックしたユーザーの共有情報は表示できません",
        ));
    }
    Ok(next.run(Request::from_parts(parts, body)).await)
}

pub(super) async fn block(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Path(share_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let owner = resolve_active_share_owner(&pool, &share_id).await?;
    if owner == i64::from(user.user_id) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "自分自身はブロックできません",
        ));
    }
    sqlx::query("INSERT OR IGNORE INTO share_blocks (viewer_id, blocked_id) VALUES (?, ?)")
        .bind(user.user_id)
        .bind(owner)
        .execute(&pool)
        .await
        .map_err(database_error)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn blocks(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
) -> Result<Json<Vec<(i64, String)>>, ApiError> {
    let rows = sqlx::query_as(
        "SELECT u.id, COALESCE(u.share_id, 'ユーザー') FROM share_blocks b
         JOIN users u ON u.id = b.blocked_id WHERE b.viewer_id = ? ORDER BY u.share_id",
    )
    .bind(user.user_id)
    .fetch_all(&pool)
    .await
    .map_err(database_error)?;
    Ok(Json(rows))
}

pub(super) async fn unblock(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Path(blocked_id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    sqlx::query("DELETE FROM share_blocks WHERE viewer_id = ? AND blocked_id = ?")
        .bind(user.user_id)
        .bind(blocked_id)
        .execute(&pool)
        .await
        .map_err(database_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(super) struct Report {
    path: String,
    reason: String,
}

pub(super) async fn report(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Path(share_id): Path<String>,
    Json(payload): Json<Report>,
) -> Result<StatusCode, ApiError> {
    let owner = resolve_active_share_owner(&pool, &share_id).await?;
    let root = format!("/share/{share_id}");
    let reason = payload.reason.trim();
    if owner == i64::from(user.user_id)
        || (payload.path != root && !payload.path.starts_with(&format!("{root}/")))
        || payload.path.len() > 250
        || reason.is_empty()
        || reason.chars().count() > 500
    {
        return Err(error(StatusCode::BAD_REQUEST, "通報内容を確認してください"));
    }

    let entry = sqlx::query(
        "INSERT INTO share_reports (reporter_id, owner_share_id, content_path, reason)
         SELECT ?, ?, ?, ? WHERE (
            SELECT COUNT(*) FROM share_reports
            WHERE reporter_id = ? AND created_at >= datetime('now', '-1 hour')
         ) < 5",
    )
    .bind(user.user_id)
    .bind(&share_id)
    .bind(&payload.path)
    .bind(reason)
    .bind(user.user_id)
    .execute(&pool)
    .await
    .map_err(database_error)?;
    if entry.rows_affected() == 0 {
        return Err(error(
            StatusCode::TOO_MANY_REQUESTS,
            "時間をおいて再度お試しください",
        ));
    }

    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
        .bind(user.user_id)
        .fetch_one(&pool)
        .await
        .map_err(database_error)?;
    let message = format!(
        "通報番号: {}\n共有ID: {share_id}\n対象: https://www.genbgt.com{}\n理由: {reason}",
        entry.last_insert_rowid(),
        payload.path
    );
    if send_contact_emails("", &email, "公開共有の通報", &message)
        .await
        .is_err()
    {
        eprintln!(
            "[ShareModeration] Notification failed for report {}",
            entry.last_insert_rowid()
        );
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn blocks_follow_the_account_after_a_share_id_change() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        super::super::init_db(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, email, password_hash, plan, share_id, sharing_enabled)
             VALUES (1, 'viewer@example.com', 'unused', 'free', 'viewer', 0),
                    (2, 'owner@example.com', 'unused', 'premium', 'old-name', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        block(
            AuthenticatedUser { user_id: 1 },
            Extension(pool.clone()),
            Path("old-name".into()),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE users SET share_id = 'new-name' WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();
        let Json(rows) = blocks(AuthenticatedUser { user_id: 1 }, Extension(pool.clone()))
            .await
            .unwrap();
        assert_eq!(rows, vec![(2, "new-name".into())]);

        unblock(
            AuthenticatedUser { user_id: 2 },
            Extension(pool.clone()),
            Path(2),
        )
        .await
        .unwrap();
        let Json(rows) = blocks(AuthenticatedUser { user_id: 1 }, Extension(pool.clone()))
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);

        unblock(
            AuthenticatedUser { user_id: 1 },
            Extension(pool.clone()),
            Path(2),
        )
        .await
        .unwrap();
        let Json(rows) = blocks(AuthenticatedUser { user_id: 1 }, Extension(pool))
            .await
            .unwrap();
        assert!(rows.is_empty());
    }
}
