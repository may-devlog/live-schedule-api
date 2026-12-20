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
            provider TEXT NOT NULL CHECK (provider IN ('stripe', 'apple', 'google_play')),
            attempt_id TEXT NOT NULL UNIQUE,
            expires_at INTEGER,
            stripe_session_id TEXT UNIQUE,
            apple_state TEXT,
            apple_launch_id TEXT
        )",
    )
    .execute(pool)
    .await?;
    let has_apple_state: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('billing_attempts') WHERE name = 'apple_state')",
    ).fetch_one(pool).await?;
    if !has_apple_state {
        // Existing Apple reservations may already have reached StoreKit.
        sqlx::query("ALTER TABLE billing_attempts ADD COLUMN apple_state TEXT")
            .execute(pool)
            .await?;
        sqlx::query("UPDATE billing_attempts SET apple_state = 'resumed' WHERE provider = 'apple'")
            .execute(pool)
            .await?;
    }
    let has_launch_id: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('billing_attempts') WHERE name = 'apple_launch_id')",
    ).fetch_one(pool).await?;
    if !has_launch_id {
        sqlx::query("ALTER TABLE billing_attempts ADD COLUMN apple_launch_id TEXT")
            .execute(pool)
            .await?;
    }
    let schema: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'billing_attempts'",
    )
    .fetch_one(pool)
    .await?;
    if !schema.contains("'google_play'") {
        let mut tx = pool.begin().await?;
        sqlx::query(
            "CREATE TABLE billing_attempts_new (
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                provider TEXT NOT NULL CHECK (provider IN ('stripe', 'apple', 'google_play')),
                attempt_id TEXT NOT NULL UNIQUE,
                expires_at INTEGER,
                stripe_session_id TEXT UNIQUE,
                apple_state TEXT,
                apple_launch_id TEXT
            )",
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO billing_attempts_new (user_id, provider, attempt_id, expires_at,
                 stripe_session_id, apple_state, apple_launch_id)
             SELECT user_id, provider, attempt_id, expires_at, stripe_session_id,
                 apple_state, apple_launch_id FROM billing_attempts",
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query("DROP TABLE billing_attempts")
            .execute(&mut *tx)
            .await?;
        sqlx::query("ALTER TABLE billing_attempts_new RENAME TO billing_attempts")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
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
) -> Result<String, ApiError> {
    clear_expired_checkout(pool, user_id).await?;
    let mut tx = pool.begin().await.map_err(database_error)?;
    let expires_at = if matches!(provider, "apple" | "google_play") {
        Some(Utc::now().timestamp() + 5 * 60)
    } else {
        expires_at
    };
    let acquired: Option<String> = sqlx::query_scalar(
        "INSERT INTO billing_attempts (user_id, provider, attempt_id, expires_at, apple_state)
         SELECT id, ?, ?, ?, CASE WHEN ? = 'apple' THEN 'prepared' END
         FROM users_with_billing_plan WHERE id = ? AND NOT subscription_in_progress
         ON CONFLICT(user_id) DO UPDATE SET provider = excluded.provider,
             attempt_id = excluded.attempt_id, expires_at = excluded.expires_at,
             apple_state = excluded.apple_state, apple_launch_id = NULL
         WHERE billing_attempts.expires_at <= unixepoch('now')
             AND ((billing_attempts.provider = 'stripe' AND billing_attempts.stripe_session_id IS NULL)
                 OR (billing_attempts.provider = 'apple' AND billing_attempts.apple_state = 'prepared')
                 OR billing_attempts.provider = 'google_play')
         RETURNING attempt_id",
    )
    .bind(provider).bind(attempt).bind(expires_at).bind(provider).bind(user_id)
    .fetch_optional(&mut *tx).await.map_err(database_error)?;
    if let Some(acquired) = acquired {
        if provider == "apple" {
            sqlx::query("INSERT INTO apple_purchase_tokens (token, user_id) VALUES (?, ?)")
                .bind(&acquired)
                .bind(user_id)
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
        }
        tx.commit().await.map_err(database_error)?;
        return Ok(acquired);
    }
    if provider == "apple" {
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT a.attempt_id FROM billing_attempts a
             JOIN users_with_billing_plan u ON u.id = a.user_id
             WHERE a.user_id = ? AND a.provider = 'apple'
                 AND a.apple_state IS NOT 'pending' AND a.apple_state IS NOT 'support_review'
                 AND NOT u.subscription_in_progress",
        )
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(database_error)?;
        if let Some(existing) = existing {
            tx.commit().await.map_err(database_error)?;
            return Ok(existing);
        }
    }
    tx.rollback().await.map_err(database_error)?;
    let state: Option<(bool, Option<String>)> = sqlx::query_as(
        "SELECT subscription_in_progress, (SELECT apple_state FROM billing_attempts WHERE user_id = u.id)
         FROM users_with_billing_plan u WHERE id = ?",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .map_err(database_error)?;
    Err(match state {
        Some((true, _)) => error(StatusCode::CONFLICT, "already_premium"),
        Some((false, Some(state))) if provider == "apple" && state == "pending" => {
            error(StatusCode::CONFLICT, "apple_purchase_pending")
        }
        Some((false, Some(state))) if state == "support_review" => {
            error(StatusCode::CONFLICT, "apple_purchase_support_review")
        }
        Some(_) => error(StatusCode::CONFLICT, "purchase_in_progress"),
        None => error(StatusCode::NOT_FOUND, "user_not_found"),
    })
}

// The free trial is available once per account, across every provider.
pub(super) async fn trial_used(pool: &Db, user_id: i64) -> Result<bool, ApiError> {
    sqlx::query_scalar("SELECT trial_used != 0 FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .map_err(database_error)?
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "user_not_found"))
}

// trial_started_at stays untouched: it only describes the former in-house trial,
// and setting it would extend access beyond what the provider granted.
pub(super) async fn mark_trial_used<'e>(
    executor: impl sqlx::Executor<'e, Database = Sqlite>,
    user_id: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE users SET trial_used = 1 WHERE id = ? AND trial_used = 0")
        .bind(user_id)
        .execute(executor)
        .await?;
    Ok(())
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

pub(super) async fn start_google_play(
    pool: &Db,
    user_id: i64,
    attempt: &str,
) -> Result<(), ApiError> {
    let result = sqlx::query(
        "UPDATE billing_attempts SET expires_at = NULL
         WHERE user_id = ? AND provider = 'google_play' AND attempt_id = ?
             AND expires_at > unixepoch('now')
             AND EXISTS (SELECT 1 FROM users_with_billing_plan
                 WHERE id = billing_attempts.user_id AND NOT subscription_in_progress)",
    )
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

pub(super) async fn start_apple(
    pool: &Db,
    user_id: i64,
    token: &str,
    launch_id: &str,
) -> Result<(), ApiError> {
    // A prepared lease alone never authorizes opening StoreKit. Once the app
    // has received permission to open it, keep both providers mutually exclusive.
    let result = sqlx::query(
        "UPDATE billing_attempts SET expires_at = NULL,
             apple_state = CASE
                 WHEN apple_state = 'prepared' THEN 'started'
                 WHEN apple_launch_id = ? THEN apple_state
                 ELSE 'resumed' END,
             apple_launch_id = ?
         WHERE user_id = ? AND provider = 'apple' AND attempt_id = ?
             AND apple_state IS NOT 'pending' AND apple_state IS NOT 'support_review'
             AND (apple_state IS NOT 'prepared' OR expires_at > unixepoch('now'))
             AND EXISTS (SELECT 1 FROM users_with_billing_plan
                 WHERE id = billing_attempts.user_id AND NOT subscription_in_progress)",
    )
    .bind(launch_id)
    .bind(launch_id)
    .bind(user_id)
    .bind(token)
    .execute(pool)
    .await
    .map_err(database_error)?;
    if result.rows_affected() == 0 {
        return Err(error(
            StatusCode::CONFLICT,
            "apple_purchase_start_unavailable",
        ));
    }
    Ok(())
}

pub(super) async fn mark_apple_pending(
    pool: &Db,
    user_id: i64,
    token: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE billing_attempts SET apple_state = 'pending'
         WHERE user_id = ? AND provider = 'apple' AND attempt_id = ?
             AND apple_state IN ('started', 'resumed', 'support_review')",
    )
    .bind(user_id)
    .bind(token)
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn cancel_apple(
    pool: &Db,
    user_id: i64,
    token: &str,
) -> Result<bool, sqlx::Error> {
    // A replay can be cancelled even though the earlier StoreKit operation is
    // still unresolved. Only an isolated, first launch may release on cancel.
    let mut tx = pool.begin().await?;
    sqlx::query(
        "DELETE FROM billing_attempts WHERE user_id = ? AND provider = 'apple'
             AND attempt_id = ? AND apple_state IN ('prepared', 'started')",
    )
    .bind(user_id)
    .bind(token)
    .execute(&mut *tx)
    .await?;
    let retained: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM billing_attempts
         WHERE user_id = ? AND provider = 'apple' AND attempt_id = ?)",
    )
    .bind(user_id)
    .bind(token)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(retained)
}

// Release a reservation whose launch was never authorized. Unlike cancel_apple, this keeps
// one that another device may already have used to open StoreKit.
pub(super) async fn release_prepared_apple(
    pool: &Db,
    user_id: i64,
    token: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM billing_attempts WHERE user_id = ? AND provider = 'apple'
             AND attempt_id = ? AND apple_state = 'prepared'",
    )
    .bind(user_id)
    .bind(token)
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
    async fn google_play_replaces_expired_preparation_and_blocks_other_providers_after_start() {
        let (_file, pool) = pool().await;
        acquire(&pool, 1, "apple", "old-apple", None).await.unwrap();
        sqlx::query("UPDATE billing_attempts SET expires_at = unixepoch('now') - 1")
            .execute(&pool)
            .await
            .unwrap();

        let (play, stripe) = tokio::join!(
            acquire(&pool, 1, "google_play", "play", None),
            acquire(
                &pool,
                1,
                "stripe",
                "stripe",
                Some(Utc::now().timestamp() + 60)
            ),
        );
        assert_ne!(play.is_ok(), stripe.is_ok());
        if stripe.is_ok() {
            release_attempt(&pool, 1, "stripe", "stripe").await.unwrap();
            acquire(&pool, 1, "google_play", "play", None)
                .await
                .unwrap();
        }
        assert!(start_apple(&pool, 1, "old-apple", "late").await.is_err());
        start_google_play(&pool, 1, "play").await.unwrap();
        assert!(start_google_play(&pool, 1, "play").await.is_err());
        release_attempt(&pool, 1, "google_play", "stale")
            .await
            .unwrap();
        for provider in ["stripe", "apple", "google_play"] {
            assert!(acquire(&pool, 1, provider, "other", None).await.is_err());
        }
        release_attempt(&pool, 1, "google_play", "play")
            .await
            .unwrap();
        acquire(&pool, 1, "apple", "next", None).await.unwrap();
    }

    #[tokio::test]
    async fn migration_keeps_existing_reservations_and_enables_google_play() {
        let (_file, pool) = pool().await;
        sqlx::query("DROP TABLE billing_attempts")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE billing_attempts (
                user_id INTEGER PRIMARY KEY, provider TEXT CHECK (provider IN ('stripe', 'apple')),
                attempt_id TEXT UNIQUE, expires_at INTEGER, stripe_session_id TEXT UNIQUE,
                apple_state TEXT, apple_launch_id TEXT
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO billing_attempts VALUES (1, 'apple', 'pending', NULL, NULL, 'pending', 'launch')",
        ).execute(&pool).await.unwrap();
        init(&pool).await.unwrap();
        init(&pool).await.unwrap();
        let reservation: (String, String) = sqlx::query_as(
            "SELECT apple_state, apple_launch_id FROM billing_attempts WHERE attempt_id = 'pending'",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!(reservation, ("pending".into(), "launch".into()));
        assert!(acquire(&pool, 1, "google_play", "blocked", None)
            .await
            .is_err());
        release_attempt(&pool, 1, "apple", "pending").await.unwrap();
        acquire(&pool, 1, "google_play", "accepted", None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn interrupted_apple_prepare_reuses_token_and_can_cancel_first_launch() {
        let (_file, pool) = pool().await;
        let first = acquire(&pool, 1, "apple", "lost-response", None)
            .await
            .unwrap();
        let resumed = acquire(&pool, 1, "apple", "new-request", None)
            .await
            .unwrap();
        assert_eq!(first, resumed);
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM apple_purchase_tokens WHERE user_id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 1);

        start_apple(&pool, 1, &resumed, "launch-one").await.unwrap();
        assert!(!cancel_apple(&pool, 1, &resumed).await.unwrap());
        acquire(&pool, 1, "stripe", "after-cancel", None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn failed_apple_prepare_releases_only_an_unlaunched_reservation() {
        let (_file, pool) = pool().await;
        let token = acquire(&pool, 1, "apple", "apple", None).await.unwrap();
        release_prepared_apple(&pool, 1, &token).await.unwrap();
        let token = acquire(&pool, 1, "apple", "apple-2", None).await.unwrap();
        assert_eq!(token, "apple-2");
        start_apple(&pool, 1, &token, "launch").await.unwrap();
        release_prepared_apple(&pool, 1, &token).await.unwrap();
        assert!(acquire(&pool, 1, "stripe", "stripe", Some(Utc::now().timestamp() + 90)).await.is_err());
    }

    #[tokio::test]
    async fn lost_start_response_can_be_retried_and_cancelled() {
        let (_file, pool) = pool().await;
        let token = acquire(&pool, 1, "apple", "original", None).await.unwrap();
        start_apple(&pool, 1, &token, "same-launch").await.unwrap();
        let retry = acquire(&pool, 1, "apple", "fresh-prepare", None)
            .await
            .unwrap();
        assert_eq!(retry, token);
        start_apple(&pool, 1, &retry, "same-launch").await.unwrap();
        cancel_apple(&pool, 1, &retry).await.unwrap();
        acquire(&pool, 1, "stripe", "after-cancel", None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn expired_apple_prepare_cannot_open_storekit_after_stripe_takes_the_slot() {
        let (_file, pool) = pool().await;
        let token = acquire(&pool, 1, "apple", "unused", None).await.unwrap();
        sqlx::query(
            "UPDATE billing_attempts SET expires_at = unixepoch('now') - 1 WHERE user_id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(start_apple(&pool, 1, &token, "launch-one").await.is_err());
        acquire(&pool, 1, "stripe", "replacement", None)
            .await
            .unwrap();
        assert!(start_apple(&pool, 1, &token, "launch-one").await.is_err());
    }

    #[tokio::test]
    async fn cancelling_a_replayed_launch_cannot_release_an_earlier_pending_purchase() {
        let (_file, pool) = pool().await;
        let token = acquire(&pool, 1, "apple", "first-launch", None)
            .await
            .unwrap();
        start_apple(&pool, 1, &token, "launch-one").await.unwrap();
        let retry = acquire(&pool, 1, "apple", "new-request", None)
            .await
            .unwrap();
        assert_eq!(retry, token);
        start_apple(&pool, 1, &retry, "launch-two").await.unwrap();
        start_apple(&pool, 1, &token, "launch-one").await.unwrap();
        assert!(cancel_apple(&pool, 1, &retry).await.unwrap());
        let (_, Json(err)) = acquire(&pool, 1, "stripe", "during-recovery", None)
            .await
            .unwrap_err();
        assert_eq!(err.error, "purchase_in_progress");
        mark_apple_pending(&pool, 1, &token).await.unwrap();
        assert!(start_apple(&pool, 1, &token, "launch-one").await.is_err());
        let (_, Json(err)) = acquire(&pool, 1, "apple", "pending-retry", None)
            .await
            .unwrap_err();
        assert_eq!(err.error, "apple_purchase_pending");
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
    async fn support_review_blocks_new_launches_and_pending_invalidates_it() {
        let (_file, pool) = pool().await;
        let token = acquire(&pool, 1, "apple", "interrupted", None)
            .await
            .unwrap();
        start_apple(&pool, 1, &token, "first").await.unwrap();
        start_apple(&pool, 1, &token, "retry").await.unwrap();
        sqlx::query("UPDATE billing_attempts SET apple_state = 'support_review' WHERE user_id = 1")
            .execute(&pool)
            .await
            .unwrap();
        for provider in ["apple", "stripe"] {
            let (_, Json(err)) = acquire(&pool, 1, provider, "blocked", None)
                .await
                .unwrap_err();
            assert_eq!(err.error, "apple_purchase_support_review");
        }
        assert!(start_apple(&pool, 1, &token, "another").await.is_err());
        assert!(cancel_apple(&pool, 1, &token).await.unwrap());
        mark_apple_pending(&pool, 1, &token).await.unwrap();
        let (_, Json(err)) = acquire(&pool, 1, "apple", "blocked", None)
            .await
            .unwrap_err();
        assert_eq!(err.error, "apple_purchase_pending");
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
