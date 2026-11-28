use super::{get_stripe_secret_key, ErrorResponse};
use axum::{http::StatusCode, Json};
use chrono::Utc;
use sqlx::{Pool, Sqlite};

type Db = Pool<Sqlite>;
type ApiError = (StatusCode, Json<ErrorResponse>);

pub(super) fn error(status: StatusCode, code: &str) -> ApiError {
    (status, Json(ErrorResponse { error: code.into() }))
}

pub(super) fn database_error(err: sqlx::Error) -> ApiError {
    eprintln!("[BillingAttempt] database: {err}");
    error(StatusCode::INTERNAL_SERVER_ERROR, "database_error")
}

pub(super) fn attempt_id() -> String {
    let mut bytes: [u8; 16] = rand::random();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{}-{}-{}-{}-{}",
        hex::encode(&bytes[..4]),
        hex::encode(&bytes[4..6]),
        hex::encode(&bytes[6..8]),
        hex::encode(&bytes[8..10]),
        hex::encode(&bytes[10..])
    )
}

pub(super) async fn init(pool: &Db) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS billing_attempts (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL CHECK (provider IN ('stripe', 'apple')),
            attempt_id TEXT NOT NULL UNIQUE,
            expires_at INTEGER,
            stripe_session_id TEXT UNIQUE
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS apple_purchase_tokens (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
        )",
    )
    .execute(pool)
    .await?;
    Ok(())
}

// The single SQLite write checks both the entitlement and the reservation.
// Never replace a published Checkout session until Stripe confirms it expired.
pub(super) async fn acquire(
    pool: &Db,
    user_id: i64,
    provider: &str,
    attempt: &str,
    expires_at: Option<i64>,
) -> Result<(), ApiError> {
    clear_expired_checkout(pool, user_id).await?;
    let mut tx = pool.begin().await.map_err(database_error)?;
    let result = sqlx::query(
        "INSERT INTO billing_attempts (user_id, provider, attempt_id, expires_at)
         SELECT id, ?, ?, ? FROM users_with_billing_plan WHERE id = ? AND NOT subscription_in_progress
         ON CONFLICT(user_id) DO UPDATE SET provider = excluded.provider,
             attempt_id = excluded.attempt_id, expires_at = excluded.expires_at
         WHERE billing_attempts.provider = 'stripe' AND billing_attempts.stripe_session_id IS NULL
             AND billing_attempts.expires_at <= unixepoch('now')",
    )
    .bind(provider).bind(attempt).bind(expires_at).bind(user_id)
    .execute(&mut *tx).await.map_err(database_error)?;
    if result.rows_affected() == 1 {
        if provider == "apple" {
            sqlx::query("INSERT INTO apple_purchase_tokens (token, user_id) VALUES (?, ?)")
                .bind(attempt)
                .bind(user_id)
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
        }
        tx.commit().await.map_err(database_error)?;
        return Ok(());
    }
    tx.rollback().await.map_err(database_error)?;
    let subscribed: Option<bool> = sqlx::query_scalar(
        "SELECT subscription_in_progress FROM users_with_billing_plan WHERE id = ?",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .map_err(database_error)?;
    Err(match subscribed {
        Some(true) => error(StatusCode::CONFLICT, "already_premium"),
        Some(false) => error(StatusCode::CONFLICT, "purchase_in_progress"),
        None => error(StatusCode::NOT_FOUND, "user_not_found"),
    })
}

pub(super) async fn attach_checkout(
    pool: &Db,
    user_id: i64,
    attempt: &str,
    session: &str,
    expires_at: i64,
) -> Result<(), ApiError> {
    let result = sqlx::query(
        "UPDATE billing_attempts SET stripe_session_id = ?, expires_at = ?
         WHERE user_id = ? AND provider = 'stripe' AND attempt_id = ?
             AND stripe_session_id IS NULL AND expires_at > unixepoch('now')
             AND EXISTS (SELECT 1 FROM users_with_billing_plan
                 WHERE id = billing_attempts.user_id AND NOT subscription_in_progress)",
    )
    .bind(session)
    .bind(expires_at)
    .bind(user_id)
    .bind(attempt)
    .execute(pool)
    .await
    .map_err(database_error)?;
    if result.rows_affected() == 0 {
        return Err(error(StatusCode::CONFLICT, "purchase_in_progress"));
    }
    Ok(())
}

pub(super) async fn release_attempt(
    pool: &Db,
    user_id: i64,
    provider: &str,
    attempt: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM billing_attempts WHERE user_id = ? AND provider = ? AND attempt_id = ?",
    )
    .bind(user_id)
    .bind(provider)
    .bind(attempt)
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn finish_checkout(pool: &Db, session_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM billing_attempts WHERE provider = 'stripe' AND stripe_session_id = ?")
        .bind(session_id)
        .execute(pool)
        .await?;
    Ok(())
}

async fn clear_expired_checkout(pool: &Db, user_id: i64) -> Result<(), ApiError> {
    let session: Option<String> = sqlx::query_scalar(
        "SELECT stripe_session_id FROM billing_attempts WHERE user_id = ? AND provider = 'stripe'
         AND stripe_session_id IS NOT NULL AND expires_at <= ?",
    )
    .bind(user_id)
    .bind(Utc::now().timestamp())
    .fetch_optional(pool)
    .await
    .map_err(database_error)?;
    let Some(session) = session else {
        return Ok(());
    };
    // Completion can race expiry. Stripe's current state decides whether the
    // reservation is safe to release; a completed session waits for its webhook.
    let response = reqwest::Client::new()
        .get(format!(
            "https://api.stripe.com/v1/checkout/sessions/{}",
            urlencoding::encode(&session)
        ))
        .basic_auth(get_stripe_secret_key(), Option::<String>::None)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| error(StatusCode::BAD_GATEWAY, "checkout_status_unavailable"))?;
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|_| error(StatusCode::BAD_GATEWAY, "checkout_status_unavailable"))?;
    if data["status"].as_str() == Some("expired") {
        finish_checkout(pool, &session)
            .await
            .map_err(database_error)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use tempfile::NamedTempFile;

    async fn pool() -> (NamedTempFile, Db) {
        let file = NamedTempFile::new().unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(2)
            .connect(&format!("sqlite:{}", file.path().display()))
            .await
            .unwrap();
        super::super::init_db(&pool).await.unwrap();
        sqlx::query("INSERT INTO users (id, email, password_hash, plan) VALUES (1, 'test@example.com', 'unused', 'free')")
            .execute(&pool).await.unwrap();
        (file, pool)
    }

    #[tokio::test]
    async fn only_one_provider_can_reserve_and_stale_cancel_cannot_unlock_it() {
        let (_file, pool) = pool().await;
        let expires = Utc::now().timestamp() + 90;
        let (apple, stripe) = tokio::join!(
            acquire(&pool, 1, "apple", "apple-one", None),
            acquire(&pool, 1, "stripe", "stripe-one", Some(expires)),
        );
        assert_ne!(apple.is_ok(), stripe.is_ok());
        let (winner, winner_attempt, loser, loser_attempt, loser_expiry) = if apple.is_ok() {
            ("apple", "apple-one", "stripe", "stripe-one", Some(expires))
        } else {
            ("stripe", "stripe-one", "apple", "apple-one", None)
        };
        release_attempt(&pool, 1, winner, "stale").await.unwrap();
        let (_, Json(failure)) = acquire(&pool, 1, loser, loser_attempt, loser_expiry)
            .await
            .unwrap_err();
        assert_eq!(failure.error, "purchase_in_progress");
        release_attempt(&pool, 1, winner, winner_attempt)
            .await
            .unwrap();
        acquire(&pool, 1, loser, loser_attempt, loser_expiry)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn expired_provisional_checkout_cannot_publish_after_another_purchase_starts() {
        let (_file, pool) = pool().await;
        let now = Utc::now().timestamp();
        acquire(&pool, 1, "stripe", "provisional", Some(now - 1))
            .await
            .unwrap();
        acquire(&pool, 1, "apple", "pending-approval", None)
            .await
            .unwrap();
        assert!(
            attach_checkout(&pool, 1, "provisional", "cs_stale", now + 3600)
                .await
                .is_err()
        );
        finish_checkout(&pool, "cs_stale").await.unwrap();
        assert!(acquire(&pool, 1, "stripe", "new-stripe", Some(now + 90))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn only_the_matching_stripe_checkout_event_can_release_a_published_session() {
        let (_file, pool) = pool().await;
        let now = Utc::now().timestamp();
        acquire(&pool, 1, "stripe", "checkout", Some(now + 90))
            .await
            .unwrap();
        attach_checkout(&pool, 1, "checkout", "cs_matching", now + 3600)
            .await
            .unwrap();
        finish_checkout(&pool, "cs_other").await.unwrap();
        assert!(acquire(&pool, 1, "apple", "blocked", None).await.is_err());
        finish_checkout(&pool, "cs_matching").await.unwrap();
        acquire(&pool, 1, "apple", "accepted", None).await.unwrap();
    }
}
