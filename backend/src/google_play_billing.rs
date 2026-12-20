use super::{
    billing_attempts::{self, database_error, error},
    AuthenticatedUser, ErrorResponse,
};
use axum::{extract::Extension, http::StatusCode, Json};
use chrono::{DateTime, SecondsFormat, Utc};
use hmac::{Hmac, Mac};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::{Pool, Sqlite};
use std::{env, sync::OnceLock, time::Duration};

type Db = Pool<Sqlite>;
type ApiError = (StatusCode, Json<ErrorResponse>);

struct Config {
    product: String,
    email: String,
    key: EncodingKey,
    account_secret: String,
    purchases_enabled: bool,
}

impl Config {
    fn get() -> Result<&'static Self, ApiError> {
        static CONFIG: OnceLock<Option<Config>> = OnceLock::new();
        CONFIG
            .get_or_init(|| {
                let file = env::var("GOOGLE_PLAY_SERVICE_ACCOUNT_FILE").ok()?;
                let credentials: Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
                let product = env::var("GOOGLE_PLAY_PRODUCT_ID").ok()?;
                let account_secret = env::var("GOOGLE_PLAY_ACCOUNT_SECRET").ok()?;
                if product.is_empty() || account_secret.len() < 32 {
                    return None;
                }
                Some(Self {
                    product,
                    email: credentials["client_email"].as_str()?.to_owned(),
                    key: EncodingKey::from_rsa_pem(credentials["private_key"].as_str()?.as_bytes())
                        .ok()?,
                    account_secret,
                    purchases_enabled: env::var("GOOGLE_PLAY_PURCHASES_ENABLED").as_deref()
                        == Ok("true"),
                })
            })
            .as_ref()
            .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "google_play_unavailable"))
    }

    fn account_id(&self, user_id: i64) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.account_secret.as_bytes())
            .expect("HMAC accepts arbitrary key lengths");
        mac.update(&user_id.to_be_bytes());
        hex::encode(mac.finalize().into_bytes())
    }

    fn allows_purchase(&self, user_id: i64) -> bool {
        self.purchases_enabled || is_tester(user_id)
    }
}

const PACKAGE: &str = "com.genbgt.app";

fn is_tester(user_id: i64) -> bool {
    env::var("GOOGLE_PLAY_TEST_USER_IDS")
        .unwrap_or_default()
        .split(',')
        .any(|id| id.trim().parse() == Ok(user_id))
}

pub(super) fn product_id(user_id: i64) -> Option<&'static str> {
    Config::get()
        .ok()
        .filter(|config| config.allows_purchase(user_id))
        .map(|config| config.product.as_str())
}

#[derive(Deserialize)]
pub(super) struct Prepare {
    reserved: bool,
}

pub(super) async fn prepare(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<Prepare>,
) -> Result<Json<Value>, ApiError> {
    let user_id = i64::from(user.user_id);
    let config = Config::get()?;
    if !config.allows_purchase(user_id) {
        return Err(error(StatusCode::FORBIDDEN, "google_play_test_only"));
    }
    if !payload.reserved {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "google_play_update_required",
        ));
    }
    let attempt = billing_attempts::attempt_id();
    let attempt_id =
        billing_attempts::acquire(&pool, user_id, "google_play", &attempt, None).await?;
    let trial_used = match billing_attempts::trial_used(&pool, user_id).await {
        Ok(used) => used,
        Err(err) => {
            let _ =
                billing_attempts::release_attempt(&pool, user_id, "google_play", &attempt_id).await;
            return Err(err);
        }
    };
    Ok(Json(json!({
        "productId": config.product,
        // The app must pick the base plan without the trial offer when this is true.
        "trialUsed": trial_used,
        "accountId": config.account_id(user_id),
        "attemptId": attempt_id,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Attempt {
    attempt_id: String,
}

pub(super) async fn start(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<Attempt>,
) -> Result<Json<Value>, ApiError> {
    let user_id = i64::from(user.user_id);
    if !Config::get()?.allows_purchase(user_id) {
        return Err(error(StatusCode::FORBIDDEN, "google_play_test_only"));
    }
    billing_attempts::start_google_play(&pool, user_id, &payload.attempt_id).await?;
    Ok(Json(json!({})))
}

pub(super) async fn cancel(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<Attempt>,
) -> Result<Json<Value>, ApiError> {
    billing_attempts::release_attempt(
        &pool,
        i64::from(user.user_id),
        "google_play",
        &payload.attempt_id,
    )
    .await
    .map_err(database_error)?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Purchase {
    purchase_token: String,
}

fn verification_error() -> ApiError {
    error(
        StatusCode::BAD_GATEWAY,
        "google_play_verification_unavailable",
    )
}

async fn access_token(config: &Config, client: &reqwest::Client) -> Result<String, ApiError> {
    #[derive(Deserialize)]
    struct Token {
        access_token: String,
    }

    let now = Utc::now().timestamp();
    let assertion = encode(
        &Header::new(Algorithm::RS256),
        &json!({
            "iss": config.email,
            "scope": "https://www.googleapis.com/auth/androidpublisher",
            "aud": "https://oauth2.googleapis.com/token",
            "iat": now,
            "exp": now + 300
        }),
        &config.key,
    )
    .map_err(|_| verification_error())?;
    let response: Token = client
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", &assertion),
        ])
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| verification_error())?
        .json()
        .await
        .map_err(|_| verification_error())?;
    Ok(response.access_token)
}

// Returns (a discounted offer was redeemed, the free trial is running now).
fn trial_state(data: &Value, line: &Value) -> (bool, bool) {
    let purchased = !matches!(
        data["subscriptionState"].as_str(),
        Some("SUBSCRIPTION_STATE_PENDING" | "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED")
    );
    let in_trial = line["offerPhase"]["freeTrial"].is_object();
    // offerId remains after the trial ends, so a late first sync is still counted.
    let redeemed = in_trial || line["offerDetails"]["offerId"].is_string();
    (purchased && redeemed, purchased && in_trial)
}

async fn verify_and_save(
    pool: &Db,
    user_id: i64,
    token: &str,
    test_only: bool,
) -> Result<&'static str, ApiError> {
    let config = Config::get()?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| verification_error())?;
    let bearer = access_token(config, &client).await?;
    let token_path = urlencoding::encode(token);
    let base = format!("https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{PACKAGE}/purchases");
    let checked_at = Utc::now().to_rfc3339_opts(SecondsFormat::Nanos, true);
    let response = client
        .get(format!("{base}/subscriptionsv2/tokens/{token_path}"))
        .bearer_auth(&bearer)
        .send()
        .await
        .map_err(|_| verification_error())?;
    if matches!(response.status().as_u16(), 400 | 404 | 410) {
        return Err(error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "google_play_purchase_unavailable",
        ));
    }
    let data: Value = response
        .error_for_status()
        .map_err(|_| verification_error())?
        .json()
        .await
        .map_err(|_| verification_error())?;
    let account_id = config.account_id(user_id);
    if data["externalAccountIdentifiers"]["obfuscatedExternalAccountId"].as_str()
        != Some(account_id.as_str())
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "google_play_purchase_account_mismatch",
        ));
    }
    let is_test_purchase = data.get("testPurchase").is_some_and(Value::is_object);
    if (test_only && !is_test_purchase) || (is_test_purchase && !is_tester(user_id)) {
        return Err(error(StatusCode::FORBIDDEN, "google_play_test_only"));
    }
    let status = match data["subscriptionState"].as_str() {
        Some("SUBSCRIPTION_STATE_ACTIVE" | "SUBSCRIPTION_STATE_CANCELED") => "active",
        Some("SUBSCRIPTION_STATE_IN_GRACE_PERIOD") => "grace_period",
        Some("SUBSCRIPTION_STATE_ON_HOLD" | "SUBSCRIPTION_STATE_PAUSED") => "billing_retry",
        Some("SUBSCRIPTION_STATE_PENDING") => "pending",
        Some("SUBSCRIPTION_STATE_EXPIRED" | "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED") => {
            "expired"
        }
        _ => return Err(verification_error()),
    };
    let line = data["lineItems"]
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|line| line["productId"].as_str() == Some(config.product.as_str()))
        })
        .ok_or_else(|| {
            error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "google_play_unknown_product",
            )
        })?;
    let expiry = line["expiryTime"]
        .as_str()
        .map(DateTime::parse_from_rfc3339)
        .transpose()
        .map_err(|_| verification_error())?;
    if matches!(status, "active" | "grace_period") && expiry.is_none() {
        return Err(verification_error());
    }
    let renews = line["autoRenewingPlan"]["autoRenewEnabled"]
        .as_bool()
        .unwrap_or(false);
    let (trial_redeemed, in_trial) = trial_state(&data, line);
    let mut tx = pool.begin().await.map_err(database_error)?;
    if trial_redeemed {
        billing_attempts::mark_trial_used(&mut *tx, user_id)
            .await
            .map_err(database_error)?;
    }
    let result = sqlx::query(
        "INSERT INTO subscriptions (user_id, provider, provider_subscription_id, status,
             current_period_end, cancel_at_period_end, is_trial, created_at, updated_at)
         SELECT id, 'google_play', ?, ?, ?, ?, ?, ?, ? FROM users WHERE id = ?
         ON CONFLICT(provider, provider_subscription_id) DO UPDATE SET
             status = excluded.status, current_period_end = excluded.current_period_end,
             cancel_at_period_end = excluded.cancel_at_period_end,
             is_trial = excluded.is_trial, updated_at = excluded.updated_at
         WHERE subscriptions.user_id = excluded.user_id AND subscriptions.updated_at <= excluded.updated_at",
    ).bind(token).bind(status).bind(expiry.map(|time| time.to_rfc3339())).bind(!renews)
        .bind(in_trial).bind(&checked_at).bind(&checked_at).bind(user_id).execute(&mut *tx).await.map_err(database_error)?;
    if result.rows_affected() > 0 {
        if let Some(attempt) =
            data["externalAccountIdentifiers"]["obfuscatedExternalProfileId"].as_str()
        {
            // Pending purchases remain exclusive through subscriptions.status.
            sqlx::query(
                "DELETE FROM billing_attempts
                 WHERE user_id = ? AND provider = 'google_play' AND attempt_id = ?
                     AND expires_at IS NULL",
            )
            .bind(user_id)
            .bind(attempt)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        }
    }
    tx.commit().await.map_err(database_error)?;
    if result.rows_affected() == 0 {
        let latest: Option<String> = sqlx::query_scalar(
            "SELECT status FROM subscriptions
             WHERE provider = 'google_play' AND provider_subscription_id = ? AND user_id = ?",
        )
        .bind(token)
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .map_err(database_error)?;
        return match latest.as_deref() {
            Some("active") => Ok("active"),
            Some("grace_period") => Ok("grace_period"),
            Some("billing_retry") => Ok("billing_retry"),
            Some("pending") => Ok("pending"),
            Some("expired") => Ok("expired"),
            _ => Err(error(
                StatusCode::CONFLICT,
                "google_play_purchase_not_updated",
            )),
        };
    }
    if matches!(status, "active" | "grace_period")
        && data["acknowledgementState"].as_str() == Some("ACKNOWLEDGEMENT_STATE_PENDING")
    {
        let product = urlencoding::encode(&config.product);
        let response = client
            .post(format!(
                "{base}/subscriptions/{product}/tokens/{token_path}:acknowledge"
            ))
            .bearer_auth(&bearer)
            .json(&json!({}))
            .send()
            .await
            .map_err(|_| verification_error())?;
        if !response.status().is_success() {
            return Err(verification_error());
        }
    }
    Ok(status)
}

pub(super) async fn sync(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(purchase): Json<Purchase>,
) -> Result<Json<Value>, ApiError> {
    let user_id = user.user_id as i64;
    let config = Config::get()?;
    if !config.allows_purchase(user_id) {
        return Err(error(StatusCode::FORBIDDEN, "google_play_test_only"));
    }
    if purchase.purchase_token.is_empty() || purchase.purchase_token.len() > 4096 {
        return Err(error(StatusCode::BAD_REQUEST, "google_play_invalid_token"));
    }
    let status = verify_and_save(
        &pool,
        user_id,
        &purchase.purchase_token,
        !config.purchases_enabled,
    )
    .await?;
    Ok(Json(json!({"status": status})))
}

pub(super) async fn reconcile(pool: Db) {
    if Config::get().is_err() {
        return;
    }
    let mut interval = tokio::time::interval(Duration::from_secs(30));
    let mut after_id = 0;
    loop {
        interval.tick().await;
        let rows: Vec<(i64, i64, String)> = match sqlx::query_as(
            "SELECT id, user_id, provider_subscription_id FROM subscriptions
             WHERE provider = 'google_play' AND status <> 'expired' AND id > ?
                 AND julianday(updated_at) < julianday('now', '-30 seconds')
             ORDER BY id LIMIT 20",
        )
        .bind(after_id)
        .fetch_all(&pool)
        .await
        {
            Ok(rows) => rows,
            Err(_) => continue,
        };
        after_id = rows.last().map_or(0, |row| row.0);
        for (_, user_id, token) in rows {
            if let Err((status, _)) = verify_and_save(&pool, user_id, &token, false).await {
                eprintln!("[GooglePlayBilling] reconciliation failed: {status}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trial_is_counted_once_purchased_and_after_it_ends() {
        let state = |state: &str, line: Value| trial_state(&json!({"subscriptionState": state}), &line);
        let trial = json!({"offerDetails": {"basePlanId": "monthly", "offerId": "trial"}, "offerPhase": {"freeTrial": {}}});
        let renewed = json!({"offerDetails": {"basePlanId": "monthly", "offerId": "trial"}, "offerPhase": {"basePrice": {}}});
        let base = json!({"offerDetails": {"basePlanId": "monthly"}, "offerPhase": {"basePrice": {}}});
        assert_eq!(state("SUBSCRIPTION_STATE_ACTIVE", trial.clone()), (true, true));
        assert_eq!(state("SUBSCRIPTION_STATE_ACTIVE", renewed), (true, false));
        assert_eq!(state("SUBSCRIPTION_STATE_ACTIVE", base), (false, false));
        assert_eq!(state("SUBSCRIPTION_STATE_PENDING", trial.clone()), (false, false));
        assert_eq!(state("SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED", trial), (false, false));
    }

    #[tokio::test]
    async fn google_play_access_tracks_subscription_status_and_expiry() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        super::super::init_db(&pool).await.unwrap();
        sqlx::query("INSERT INTO users (id, email, password_hash, plan) VALUES (1, 'play@example.com', 'unused', 'free')")
            .execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO subscriptions (user_id, provider, provider_subscription_id, status, current_period_end)
             VALUES (1, 'google_play', 'test-token', 'pending', datetime('now', '+1 day'))",
        ).execute(&pool).await.unwrap();
        let plan = || async {
            sqlx::query_as::<_, (String, bool, bool)>(
                "SELECT billing_plan, subscription_in_progress, has_apple_subscription
                 FROM users_with_billing_plan WHERE id = 1",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        assert_eq!(plan().await, ("free".into(), true, false));
        sqlx::query("UPDATE subscriptions SET status = 'active', cancel_at_period_end = 1")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(plan().await, ("premium".into(), true, false));
        sqlx::query("UPDATE subscriptions SET current_period_end = datetime('now', '-1 day')")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(plan().await, ("free".into(), false, false));
    }
}
