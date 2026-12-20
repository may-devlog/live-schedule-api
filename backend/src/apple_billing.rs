use super::{billing_attempts, AuthenticatedUser, ErrorResponse};
use axum::{extract::Extension, http::StatusCode, Json};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, SecondsFormat, Utc};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sqlx::{Pool, Sqlite};
use std::{env, sync::OnceLock, time::Duration};

type ApiError = (StatusCode, Json<ErrorResponse>);
type Db = Pool<Sqlite>;

#[derive(Clone, Copy, Deserialize)]
enum Environment {
    Production,
    Sandbox,
}

impl Environment {
    fn label(self) -> &'static str {
        match self {
            Self::Production => "Production",
            Self::Sandbox => "Sandbox",
        }
    }

    fn host(self) -> &'static str {
        match self {
            Self::Production => "api.storekit.apple.com",
            Self::Sandbox => "api.storekit-sandbox.apple.com",
        }
    }

    fn allowed(self, user_id: i64) -> bool {
        matches!(self, Self::Production)
            || env::var("APPLE_SANDBOX_USER_IDS")
                .unwrap_or_default()
                .split(',')
                .any(|id| id.trim().parse::<i64>() == Ok(user_id))
    }
}

struct AppleConfig {
    bundle_id: String,
    product_id: String,
    issuer_id: String,
    key_id: String,
    key: EncodingKey,
}

impl AppleConfig {
    fn load() -> Option<Self> {
        let key = env::var("APPLE_IAP_PRIVATE_KEY_FILE").ok()?;
        Some(Self {
            bundle_id: env::var("APPLE_IAP_BUNDLE_ID").unwrap_or_else(|_| "com.genbgt.app".into()),
            product_id: env::var("APPLE_IAP_PRODUCT_ID")
                .ok()
                .filter(|id| !id.is_empty())?,
            issuer_id: env::var("APPLE_IAP_ISSUER_ID").ok()?,
            key_id: env::var("APPLE_IAP_KEY_ID").ok()?,
            key: EncodingKey::from_ec_pem(&std::fs::read(key).ok()?).ok()?,
        })
    }

    fn get() -> Result<&'static Self, ApiError> {
        static CONFIG: OnceLock<Option<AppleConfig>> = OnceLock::new();
        CONFIG
            .get_or_init(Self::load)
            .as_ref()
            .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "apple_billing_unavailable"))
    }
}

pub(super) fn product_id() -> Option<&'static str> {
    AppleConfig::get()
        .ok()
        .map(|config| config.product_id.as_str())
}

fn error(status: StatusCode, code: &str) -> ApiError {
    (status, Json(ErrorResponse { error: code.into() }))
}

fn database_error(err: sqlx::Error) -> ApiError {
    eprintln!("[AppleBilling] database: {err}");
    error(StatusCode::INTERNAL_SERVER_ERROR, "database_error")
}

fn upstream_error(err: impl std::fmt::Display) -> ApiError {
    eprintln!("[AppleBilling] App Store Server API: {err}");
    error(StatusCode::BAD_GATEWAY, "apple_verification_unavailable")
}

fn payload<T: DeserializeOwned>(jws: &str) -> Option<T> {
    let encoded = jws.split('.').nth(1)?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|byte| byte.is_ascii_digit())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transaction {
    bundle_id: String,
    product_id: String,
    environment: Environment,
    transaction_id: String,
    original_transaction_id: String,
    app_account_token: Option<String>,
    expires_date: i64,
    offer_type: Option<i32>,
}

impl Transaction {
    // offerType 1 is an introductory offer, which GenBGT uses only for the free trial.
    fn is_trial(&self) -> bool {
        self.offer_type == Some(1)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Renewal {
    auto_renew_status: u8,
    grace_period_expires_date: Option<i64>,
}

struct Subscription {
    transaction: Transaction,
    status: &'static str,
    expires_at: DateTime<Utc>,
    renews: bool,
    requested_at: DateTime<Utc>,
}

async fn apple_get(
    config: &AppleConfig,
    environment: Environment,
    path: &str,
) -> Result<Option<Value>, ApiError> {
    static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    let http = HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("build App Store Server API client")
    });
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(config.key_id.clone());
    let now = Utc::now();
    let jwt = encode(
        &header,
        &json!({
            "iss": config.issuer_id,
            "iat": now.timestamp(),
            "exp": now.timestamp() + 300,
            "aud": "appstoreconnect-v1",
            "bid": config.bundle_id,
        }),
        &config.key,
    )
    .map_err(upstream_error)?;

    // Only data read from Apple's authenticated HTTPS API may update access.
    let response = http
        .get(format!("https://{}/inApps/{path}", environment.host()))
        .bearer_auth(jwt)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(upstream_error)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    response
        .error_for_status()
        .map_err(upstream_error)?
        .json()
        .await
        .map(Some)
        .map_err(upstream_error)
}

async fn apple_subscription(
    config: &AppleConfig,
    environment: Environment,
    original_id: &str,
) -> Result<Option<Subscription>, ApiError> {
    let requested_at = Utc::now();
    let path = format!("v1/subscriptions/{original_id}");
    let Some(body) = apple_get(config, environment, &path).await? else {
        return Ok(None);
    };
    let groups = body["data"]
        .as_array()
        .ok_or_else(|| upstream_error("missing subscription data"))?;
    for item in groups
        .iter()
        .filter_map(|group| group["lastTransactions"].as_array())
        .flatten()
    {
        if item["originalTransactionId"].as_str() != Some(original_id) {
            continue;
        }
        let transaction: Transaction = item["signedTransactionInfo"]
            .as_str()
            .and_then(payload)
            .ok_or_else(|| upstream_error("missing transaction information"))?;
        if transaction.bundle_id != config.bundle_id
            || transaction.product_id != config.product_id
            || transaction.environment.label() != environment.label()
            || transaction.original_transaction_id != original_id
        {
            return Ok(None);
        }
        let renewal: Renewal = item["signedRenewalInfo"]
            .as_str()
            .and_then(payload)
            .ok_or_else(|| upstream_error("missing renewal information"))?;
        let status = match item["status"].as_u64() {
            Some(1) => "active",
            Some(2) => "expired",
            Some(3) => "billing_retry",
            Some(4) => "grace_period",
            Some(5) => "revoked",
            _ => return Err(upstream_error("unknown subscription status")),
        };
        let expires_date = if status == "grace_period" {
            renewal
                .grace_period_expires_date
                .ok_or_else(|| upstream_error("missing grace period expiration"))?
        } else {
            transaction.expires_date
        };
        let expires_at = DateTime::from_timestamp_millis(expires_date)
            .ok_or_else(|| upstream_error("invalid expiration"))?;
        return Ok(Some(Subscription {
            transaction,
            status,
            expires_at,
            renews: renewal.auto_renew_status == 1,
            requested_at,
        }));
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Purchase {
    original_transaction_id: String,
    environment: Environment,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Prepare {
    app_transaction_id: Option<String>,
    // What the app showed, when the trial mattered to what it offered.
    expected_trial_used: Option<bool>,
}

// Set this once the introductory offer exists in App Store Connect.
fn intro_offer_enabled() -> bool {
    env::var("APPLE_INTRO_OFFER_ENABLED").as_deref() == Ok("true")
}

// Apple rejects this token when it has an `exp` claim.
fn block_intro_offer_claims(
    issuer_id: &str,
    bundle_id: &str,
    product_id: &str,
    app_transaction_id: &str,
) -> Value {
    json!({
        "iss": issuer_id,
        "iat": Utc::now().timestamp(),
        "aud": "introductory-offer-eligibility",
        "bid": bundle_id,
        "nonce": billing_attempts::attempt_id(),
        "productId": product_id,
        "allowIntroductoryOffer": false,
        "transactionId": app_transaction_id,
    })
}

// Apple decides eligibility per Apple Account, so an account that already used its
// trial elsewhere needs a signed override that blocks the introductory offer.
fn block_intro_offer(config: &AppleConfig, app_transaction_id: &str) -> Result<String, ApiError> {
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(config.key_id.clone());
    encode(
        &header,
        &block_intro_offer_claims(
            &config.issuer_id,
            &config.bundle_id,
            &config.product_id,
            app_transaction_id,
        ),
        &config.key,
    )
    .map_err(|err| {
        eprintln!("[AppleBilling] intro offer signature: {err}");
        error(StatusCode::INTERNAL_SERVER_ERROR, "apple_signature_failed")
    })
}

// App versions without trial support send no body.
pub(super) async fn prepare(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    body: Option<Json<Prepare>>,
) -> Result<Json<Value>, ApiError> {
    let config = AppleConfig::get()?;
    let user_id = user.user_id as i64;
    let token = billing_attempts::attempt_id();
    let token = billing_attempts::acquire(&pool, user_id, "apple", &token, None).await?;
    // Read the trial state only while holding the reservation, so that a trial
    // started through another provider in between cannot be missed.
    match prepare_trial(config, &pool, user_id, body.map(|Json(body)| body)).await {
        Ok((trial_used, intro_offer_jws)) => Ok(Json(
            json!({"productId": config.product_id, "appAccountToken": token, "launchId": billing_attempts::attempt_id(),
                "trialUsed": trial_used, "introOfferJws": intro_offer_jws}),
        )),
        Err(err) => {
            let _ = billing_attempts::release_prepared_apple(&pool, user_id, &token).await;
            Err(err)
        }
    }
}

async fn prepare_trial(
    config: &AppleConfig,
    pool: &Db,
    user_id: i64,
    body: Option<Prepare>,
) -> Result<(bool, Option<String>), ApiError> {
    let trial_used = billing_attempts::trial_used(pool, user_id).await?;
    let expected = body.as_ref().and_then(|body| body.expected_trial_used);
    if expected.is_some_and(|expected| expected != trial_used) {
        return Err(error(StatusCode::CONFLICT, "trial_status_changed"));
    }
    if !trial_used || !intro_offer_enabled() {
        return Ok((trial_used, None));
    }
    let id = body
        .and_then(|body| body.app_transaction_id)
        .filter(|id| valid_id(id))
        .ok_or_else(|| error(StatusCode::CONFLICT, "apple_trial_check_unavailable"))?;
    Ok((trial_used, Some(block_intro_offer(config, &id)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PurchaseAttempt {
    app_account_token: String,
}

pub(super) async fn cancel(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<PurchaseAttempt>,
) -> Result<StatusCode, ApiError> {
    let retained =
        billing_attempts::cancel_apple(&pool, user.user_id as i64, &payload.app_account_token)
            .await
            .map_err(database_error)?;
    if retained {
        return Err(error(
            StatusCode::CONFLICT,
            "apple_purchase_cancel_unconfirmed",
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StartPurchaseAttempt {
    app_account_token: String,
    launch_id: String,
}

pub(super) async fn start(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<StartPurchaseAttempt>,
) -> Result<StatusCode, ApiError> {
    if payload.launch_id.len() != 36
        || !payload
            .launch_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_apple_launch"));
    }
    billing_attempts::start_apple(
        &pool,
        user.user_id as i64,
        &payload.app_account_token,
        &payload.launch_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn pending(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(payload): Json<PurchaseAttempt>,
) -> Result<StatusCode, ApiError> {
    billing_attempts::mark_apple_pending(&pool, user.user_id as i64, &payload.app_account_token)
        .await
        .map_err(database_error)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn sync_purchase(
    user: AuthenticatedUser,
    Extension(pool): Extension<Db>,
    Json(purchase): Json<Purchase>,
) -> Result<Json<Value>, ApiError> {
    let config = AppleConfig::get()?;
    let user_id = user.user_id as i64;
    if !valid_id(&purchase.original_transaction_id) || !purchase.environment.allowed(user_id) {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_apple_purchase"));
    }
    let subscription = apple_subscription(
        config,
        purchase.environment,
        &purchase.original_transaction_id,
    )
    .await?
    .ok_or_else(|| error(StatusCode::NOT_FOUND, "apple_purchase_not_found"))?;
    let owner = owner_for_transaction(&pool, &subscription.transaction).await?;
    if owner != Some(user_id) {
        return Err(error(
            StatusCode::CONFLICT,
            "apple_purchase_account_mismatch",
        ));
    }
    record_past_trial(config, &pool, user_id, &subscription.transaction).await?;
    save_subscription(&pool, user_id, &subscription).await?;
    Ok(Json(json!({"synced": true})))
}

fn subscription_key(environment: Environment, original_id: &str) -> String {
    format!("{}:{original_id}", environment.label())
}

async fn owner_for_transaction(
    pool: &Db,
    transaction: &Transaction,
) -> Result<Option<i64>, ApiError> {
    let Some(token) = &transaction.app_account_token else {
        return Ok(None);
    };
    sqlx::query_scalar("SELECT user_id FROM apple_billing_owners WHERE token = lower(?)")
        .bind(token)
        .fetch_optional(pool)
        .await
        .map_err(database_error)
}

// The subscription API returns only the latest transaction. When GenBGT first sees a
// subscription after its trial already renewed, read the trial from the history.
async fn record_past_trial(
    config: &AppleConfig,
    pool: &Db,
    user_id: i64,
    transaction: &Transaction,
) -> Result<(), ApiError> {
    if transaction.is_trial()
        || transaction.transaction_id == transaction.original_transaction_id
        || billing_attempts::trial_used(pool, user_id).await?
    {
        return Ok(());
    }
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM subscriptions
         WHERE user_id = ? AND provider = 'apple' AND provider_subscription_id = ?)",
    )
    .bind(user_id)
    .bind(subscription_key(
        transaction.environment,
        &transaction.original_transaction_id,
    ))
    .fetch_one(pool)
    .await
    .map_err(database_error)?;
    if known {
        return Ok(());
    }
    // Pages are sorted by modification date, so the trial can be on any of them.
    let path = format!(
        "v2/history/{}?sort=ASCENDING&productId={}",
        transaction.original_transaction_id,
        urlencoding::encode(&config.product_id)
    );
    let mut revision: Option<String> = None;
    loop {
        let page_path = match &revision {
            Some(revision) => format!("{path}&revision={}", urlencoding::encode(revision)),
            None => path.clone(),
        };
        let history = apple_get(config, transaction.environment, &page_path)
            .await?
            .ok_or_else(|| upstream_error("missing transaction history"))?;
        for past in history["signedTransactions"]
            .as_array()
            .ok_or_else(|| upstream_error("missing transaction history"))?
            .iter()
            .filter_map(|jws| jws.as_str().and_then(payload::<Transaction>))
            .filter(Transaction::is_trial)
        {
            // Another GenBGT account may have used the trial on the same Apple Account.
            if owner_for_transaction(pool, &past).await? == Some(user_id) {
                return billing_attempts::mark_trial_used(pool, user_id)
                    .await
                    .map_err(database_error);
            }
        }
        revision = next_history_revision(&history, revision.as_deref())?;
        if revision.is_none() {
            return Ok(());
        }
    }
}

// Fail instead of saving the subscription when Apple reports more pages but does not
// say how to get them, because the history is not checked again after that.
fn next_history_revision(
    history: &Value,
    current: Option<&str>,
) -> Result<Option<String>, ApiError> {
    if history["hasMore"].as_bool() != Some(true) {
        return Ok(None);
    }
    history["revision"]
        .as_str()
        .filter(|next| Some(*next) != current)
        .map(|next| Some(next.to_owned()))
        .ok_or_else(|| upstream_error("missing transaction history revision"))
}

async fn save_subscription(
    pool: &Db,
    user_id: i64,
    subscription: &Subscription,
) -> Result<(), ApiError> {
    let transaction = &subscription.transaction;
    let key = subscription_key(
        transaction.environment,
        &transaction.original_transaction_id,
    );
    let updated_at = subscription
        .requested_at
        .to_rfc3339_opts(SecondsFormat::Nanos, true);
    if transaction.is_trial() {
        billing_attempts::mark_trial_used(pool, user_id)
            .await
            .map_err(database_error)?;
    }
    // Insert only while the owner is present, including when deletion races the Apple API request.
    let result = sqlx::query(
        "INSERT INTO subscriptions (user_id, provider, provider_subscription_id, status,
            current_period_end, cancel_at_period_end, is_trial, created_at, updated_at)
         SELECT user_id, 'apple', ?, ?, ?, ?, ?, ?, ? FROM apple_billing_owners WHERE user_id = ? AND token = lower(?)
         ON CONFLICT(provider, provider_subscription_id) DO UPDATE SET
            status = excluded.status, current_period_end = excluded.current_period_end,
            cancel_at_period_end = excluded.cancel_at_period_end,
            is_trial = excluded.is_trial, updated_at = excluded.updated_at
         WHERE subscriptions.user_id = excluded.user_id AND subscriptions.updated_at <= excluded.updated_at",
    )
    .bind(&key).bind(subscription.status).bind(subscription.expires_at.to_rfc3339())
    .bind(!subscription.renews).bind(transaction.is_trial()).bind(&updated_at).bind(&updated_at).bind(user_id)
    .bind(&transaction.app_account_token)
    .execute(pool).await.map_err(database_error)?;
    if result.rows_affected() == 0 {
        let already_synced: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM subscriptions s JOIN apple_billing_owners a ON a.user_id = s.user_id
             WHERE s.user_id = ? AND a.token = lower(?) AND s.provider = 'apple' AND s.provider_subscription_id = ?)",
        ).bind(user_id).bind(&transaction.app_account_token).bind(&key)
            .fetch_one(pool).await.map_err(database_error)?;
        if !already_synced {
            return Err(error(
                StatusCode::CONFLICT,
                "apple_purchase_account_mismatch",
            ));
        }
    }
    if let Some(token) = &transaction.app_account_token {
        // Only this verified attempt may release its reservation. Restoring a
        // different or older purchase cannot release a pending attempt.
        billing_attempts::release_attempt(pool, user_id, "apple", &token.to_lowercase())
            .await
            .map_err(database_error)?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Notification {
    signed_payload: String,
}

pub(super) async fn notification(
    Extension(pool): Extension<Db>,
    Json(notification): Json<Notification>,
) -> Result<StatusCode, ApiError> {
    let config = AppleConfig::get()?;
    // The incoming JWS is an untrusted lookup hint. Check it against a known
    // GenBGT account before calling Apple, and persist only Apple's API response.
    let body: Value = payload(&notification.signed_payload)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_apple_notification"))?;
    let Some(hint): Option<Transaction> = body["data"]["signedTransactionInfo"]
        .as_str()
        .and_then(payload)
    else {
        return Ok(StatusCode::NO_CONTENT);
    };
    if hint.bundle_id != config.bundle_id
        || hint.product_id != config.product_id
        || !valid_id(&hint.original_transaction_id)
    {
        return Ok(StatusCode::NO_CONTENT);
    }
    let Some(user_id) = owner_for_transaction(&pool, &hint).await? else {
        return Ok(StatusCode::NO_CONTENT);
    };
    if !hint.environment.allowed(user_id) {
        return Ok(StatusCode::NO_CONTENT);
    }
    static LOOKUPS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _permit = LOOKUPS
        .try_acquire()
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "apple_notification_busy"))?;
    let subscription = apple_subscription(config, hint.environment, &hint.original_transaction_id)
        .await?
        .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "apple_purchase_not_found"))?;
    if owner_for_transaction(&pool, &subscription.transaction).await? == Some(user_id) {
        record_past_trial(config, &pool, user_id, &subscription.transaction).await?;
        save_subscription(&pool, user_id, &subscription).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

// Recover missed notifications for existing subscriptions. Page by id so a
// single failing lookup cannot stall the rest of the accounts.
pub(super) async fn reconcile(pool: Db) {
    let Ok(config) = AppleConfig::get() else {
        return;
    };
    let mut interval = tokio::time::interval(Duration::from_secs(60));
    let mut after_id = 0;
    loop {
        interval.tick().await;
        let rows: Vec<(i64, i64, String)> = match sqlx::query_as(
            "SELECT id, user_id, provider_subscription_id FROM subscriptions
             WHERE provider = 'apple' AND id > ?
                 AND (status IN ('active', 'grace_period', 'billing_retry')
                     OR julianday(current_period_end) > julianday('now', '-30 days'))
                 AND (
                     julianday(updated_at) < julianday('now', '-15 minutes')
                     OR (status IN ('active', 'grace_period')
                         AND julianday(current_period_end) <= julianday('now', '+2 minutes')
                         AND julianday(updated_at) < julianday('now', '-45 seconds'))
                 )
             ORDER BY id LIMIT 20",
        )
        .bind(after_id)
        .fetch_all(&pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) => {
                let _ = database_error(err);
                continue;
            }
        };
        after_id = if rows.len() == 20 {
            rows.last().map_or(0, |row| row.0)
        } else {
            0
        };
        for (_, user_id, key) in rows {
            let (environment, original_id) = match key.split_once(':') {
                Some(("Production", original_id)) => (Environment::Production, original_id),
                Some(("Sandbox", original_id)) => (Environment::Sandbox, original_id),
                _ => continue,
            };
            if !valid_id(original_id) || !environment.allowed(user_id) {
                continue;
            }
            if let Ok(Some(subscription)) =
                apple_subscription(config, environment, original_id).await
            {
                if matches!(owner_for_transaction(&pool, &subscription.transaction).await, Ok(Some(owner)) if owner == user_id)
                {
                    let _ = save_subscription(&pool, user_id, &subscription).await;
                }
            }
        }
    }
}

pub(super) async fn init(pool: &Db) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS apple_billing_accounts (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            token TEXT NOT NULL UNIQUE DEFAULT (
                lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
                substr(lower(hex(randomblob(2))), 2) || '-' ||
                substr('89ab', (random() & 3) + 1, 1) ||
                substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
            )
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE VIEW IF NOT EXISTS apple_billing_owners AS
         SELECT token, user_id FROM apple_billing_accounts
         UNION ALL SELECT token, user_id FROM apple_purchase_tokens",
    )
    .execute(pool)
    .await?;
    let mut tx = pool.begin().await?;
    sqlx::query("DROP VIEW IF EXISTS users_with_billing_plan")
        .execute(&mut *tx)
        .await?;
    // Keep the existing Stripe/admin plan separate. Apple access expires by time
    // even during a server-notification outage.
    sqlx::query(
        "CREATE VIEW IF NOT EXISTS users_with_billing_plan AS
         SELECT u.*, CASE WHEN u.has_apple_access OR u.has_google_play_access THEN 'premium' ELSE u.plan END AS billing_plan,
             (u.plan = 'premium' OR u.has_apple_subscription OR u.has_google_play_subscription OR EXISTS (
                 SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.provider = 'stripe'
                     AND s.status IN ('active', 'trialing', 'past_due', 'incomplete')
             )) AS subscription_in_progress
         FROM (
             SELECT users.*, EXISTS (
                 SELECT 1 FROM subscriptions s WHERE s.user_id = users.id AND s.provider = 'apple'
                     AND s.status IN ('active', 'grace_period')
                     AND julianday(s.current_period_end) > julianday('now')
             ) AS has_apple_access, EXISTS (
                 SELECT 1 FROM subscriptions s WHERE s.user_id = users.id AND s.provider = 'apple'
                     AND (s.status = 'billing_retry' OR (s.status IN ('active', 'grace_period')
                         AND (s.cancel_at_period_end = 0 OR julianday(s.current_period_end) > julianday('now'))))
             ) AS has_apple_subscription, EXISTS (
                 SELECT 1 FROM subscriptions s WHERE s.user_id = users.id AND s.provider = 'google_play'
                     AND s.status IN ('active', 'grace_period')
                     AND julianday(s.current_period_end) > julianday('now')
             ) AS has_google_play_access, EXISTS (
                 SELECT 1 FROM subscriptions s WHERE s.user_id = users.id AND s.provider = 'google_play'
                     AND (s.status IN ('pending', 'billing_retry')
                         OR (s.status IN ('active', 'grace_period') AND julianday(s.current_period_end) > julianday('now')))
             ) AS has_google_play_subscription FROM users
         ) u",
    ).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;

    #[test]
    fn intro_offer_override_blocks_the_offer_and_has_no_expiration() {
        let claims = block_intro_offer_claims("issuer", "com.genbgt.app", "monthly", "1001");
        assert_eq!(claims["aud"], "introductory-offer-eligibility");
        assert_eq!(claims["allowIntroductoryOffer"], false);
        assert_eq!(claims["transactionId"], "1001");
        assert!(claims.get("exp").is_none());
    }

    #[test]
    fn history_is_read_until_the_last_page() {
        let page = |more, revision| json!({"hasMore": more, "revision": revision});
        let next = |page: Value, current| next_history_revision(&page, current);
        assert_eq!(next(page(true, "r1"), None).unwrap().as_deref(), Some("r1"));
        assert_eq!(next(page(true, "r2"), Some("r1")).unwrap().as_deref(), Some("r2"));
        assert_eq!(next(page(false, "r2"), Some("r1")).unwrap(), None);
        assert!(next(page(true, "r1"), Some("r1")).is_err());
        assert!(next(json!({"hasMore": true}), None).is_err());
    }

    #[tokio::test]
    async fn apple_purchase_sync_preserves_other_entitlements_and_ignores_stale_updates() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        super::super::init_db(&pool).await.unwrap();
        sqlx::query("INSERT INTO users (id, email, password_hash, plan) VALUES (1, 'test@example.com', 'unused', 'free')")
            .execute(&pool).await.unwrap();
        let token: String = sqlx::query_scalar(
            "INSERT INTO apple_billing_accounts (user_id) VALUES (1) RETURNING token",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(token.len(), 36);
        assert_eq!(&token[14..15], "4");

        let now = Utc::now();
        let mut subscription = Subscription {
            transaction: Transaction {
                bundle_id: "com.genbgt.app".into(),
                product_id: "test.monthly".into(),
                environment: Environment::Production,
                transaction_id: "1001".into(),
                original_transaction_id: "1001".into(),
                app_account_token: Some(token.to_uppercase()),
                expires_date: 0,
                offer_type: None,
            },
            status: "active",
            expires_at: now + TimeDelta::days(1),
            renews: true,
            requested_at: now,
        };
        let plan = || async {
            sqlx::query_scalar::<_, String>(
                "SELECT billing_plan FROM users_with_billing_plan WHERE id = 1",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        };

        assert_eq!(
            owner_for_transaction(&pool, &subscription.transaction)
                .await
                .unwrap(),
            Some(1)
        );
        let pending = billing_attempts::attempt_id();
        billing_attempts::acquire(&pool, 1, "apple", &pending, None)
            .await
            .unwrap();
        save_subscription(&pool, 1, &subscription).await.unwrap();
        let reservation = || async {
            sqlx::query_scalar::<_, String>(
                "SELECT attempt_id FROM billing_attempts WHERE user_id = 1",
            )
            .fetch_optional(&pool)
            .await
            .unwrap()
        };
        assert_eq!(reservation().await.as_deref(), Some(pending.as_str()));
        assert!(!billing_attempts::trial_used(&pool, 1).await.unwrap());
        subscription.transaction.offer_type = Some(1);
        subscription.transaction.app_account_token = Some(pending);
        save_subscription(&pool, 1, &subscription).await.unwrap();
        assert_eq!(reservation().await, None);
        assert!(billing_attempts::trial_used(&pool, 1).await.unwrap());
        assert_eq!(plan().await, "premium");

        subscription.status = "revoked";
        subscription.requested_at = now - TimeDelta::seconds(1);
        save_subscription(&pool, 1, &subscription).await.unwrap();
        assert_eq!(plan().await, "premium");

        sqlx::query("UPDATE users SET plan = 'premium' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        subscription.requested_at = now + TimeDelta::seconds(1);
        save_subscription(&pool, 1, &subscription).await.unwrap();
        assert_eq!(plan().await, "premium");

        sqlx::query("UPDATE users SET plan = 'free' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(plan().await, "free");
        subscription.status = "active";
        subscription.requested_at = now + TimeDelta::seconds(2);
        subscription.expires_at = now - TimeDelta::seconds(1);
        save_subscription(&pool, 1, &subscription).await.unwrap();
        assert_eq!(plan().await, "free");
    }
}
