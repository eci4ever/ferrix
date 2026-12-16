pub(crate) mod accounts;
mod activity;
pub(crate) mod api_keys;
mod invitation_email;
mod login;
mod management;
mod organization_lists;
mod organizations;
pub(crate) mod permissions;
mod platform_organization;
pub(crate) mod platform_settings;
mod scan_allowlist;
pub(crate) mod scan_policy;
mod security;
pub(crate) mod sessions;
mod social;
use crate::{ApiError, AppState};
use axum::{
    Router,
    extract::DefaultBodyLimit,
    routing::{get, post},
};
pub use platform_settings::ingress::{
    initialize as initialize_ingress, run_worker as run_ingress_worker,
};
use rand::RngCore;
pub use sessions::{AuthConfig, Identity};
use sha2::{Digest, Sha256};

pub fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route(
            "/organizations/scan-allowlist",
            get(scan_allowlist::list).post(scan_allowlist::change),
        )
        .route(
            "/admin/organizations/{id}/scan-allowlist",
            get(scan_allowlist::platform_list).post(scan_allowlist::platform_change),
        )
        .route("/organizations/scan-schedule", post(scan_policy::schedule))
        .route("/organizations/scan-policy", post(scan_policy::update))
        .route(
            "/admin/organizations/{id}/scan-policy",
            post(scan_policy::platform_update),
        )
        .route("/ingress", get(platform_settings::ingress::get))
        .route("/platform-settings", get(platform_settings::get))
        .route(
            "/platform-settings/email/test",
            post(platform_settings::test_email),
        )
        .route(
            "/platform-settings/{section}",
            post(platform_settings::save),
        )
        .route(
            "/profile",
            get(accounts::profile).post(accounts::save_profile),
        )
        .route("/api-keys", get(api_keys::list).post(api_keys::create))
        .route("/api-keys/{id}/revoke", post(api_keys::revoke))
        .route("/api-keys/{id}/usage", get(api_keys::usage))
        .route("/social/accounts", get(social::account))
        .route("/social/{provider}/link", post(social::link))
        .route("/social/{provider}/unlink", post(social::unlink))
        .route("/session", get(sessions::current))
        .route("/sign-out", post(sessions::sign_out))
        .route("/sessions", get(sessions::list))
        .route("/sessions/{id}/revoke", post(sessions::revoke))
        .route("/sessions/revoke-others", post(sessions::revoke_others))
        .route("/reauthenticate", post(accounts::reauthenticate))
        .route("/change-password", post(accounts::change_password))
        .route(
            "/organizations",
            get(organizations::list).post(organizations::create),
        )
        .route("/organizations/switch", post(organizations::switch))
        .route("/members", get(organizations::members))
        .route("/members/search", get(organization_lists::members))
        .route("/invitations/search", get(organization_lists::invitations))
        .route(
            "/organizations/policy",
            get(organization_lists::get_limits).post(organization_lists::update_limits),
        )
        .route(
            "/admin/organizations/search",
            get(organization_lists::organizations),
        )
        .route(
            "/admin/organizations/{id}/members",
            get(organization_lists::platform_members),
        )
        .route(
            "/admin/organizations/{id}/policy",
            get(organization_lists::platform_limits)
                .post(organization_lists::update_platform_limits),
        )
        .route("/members/{id}/role", post(organizations::role))
        .route("/members/{id}/remove", post(organizations::remove))
        .route(
            "/invitations",
            get(organizations::invitations).post(organizations::invite),
        )
        .route(
            "/invitations/{id}/revoke",
            post(organizations::revoke_invite),
        )
        .route(
            "/admin/organizations",
            get(management::all_organizations).post(organizations::create),
        )
        .route(
            "/admin/organizations/{id}",
            get(platform_organization::detail).post(management::platform_update_organization),
        )
        .route(
            "/admin/organizations/{id}/delete",
            post(management::platform_delete_organization),
        )
        .route(
            "/admin/organizations/{id}/members/{target}/role",
            post(platform_organization::role),
        )
        .route(
            "/admin/organizations/{id}/members/{target}/remove",
            post(platform_organization::remove),
        )
        .route(
            "/admin/organizations/{id}/invitations",
            get(organization_lists::platform_invitations).post(platform_organization::invite),
        )
        .route(
            "/admin/organizations/{id}/invitations/{invite}/renew",
            post(platform_organization::renew),
        )
        .route(
            "/admin/organizations/{id}/invitations/{invite}/revoke",
            post(platform_organization::revoke),
        )
        .route("/admin/users", get(management::users))
        .route(
            "/admin/users/{id}/revoke-api-keys",
            post(api_keys::admin_revoke),
        )
        .route("/admin/users/{id}", get(management::user_detail))
        .route("/admin/users/{id}/role", post(management::user_role))
        .route("/admin/users/{id}/delete", post(management::delete_user))
        .route(
            "/organizations/current",
            get(management::organization).post(management::update_organization),
        )
        .route("/organizations/transfer", post(management::transfer))
        .route("/organizations/leave", post(management::leave))
        .route(
            "/organizations/delete",
            post(management::delete_organization),
        )
        .route(
            "/invitations/{id}/renew",
            post(management::renew_invitation),
        )
        .route(
            "/admin/users/{id}/password-reset",
            post(accounts::issue_reset),
        )
        .route("/admin/users/{id}/ban", post(management::ban))
        .route(
            "/admin/users/{id}/revoke-sessions",
            post(accounts::revoke_user_sessions),
        )
        .route("/security", get(security::status))
        .route("/audit", get(security::audit))
        .route("/activity", get(activity::list))
        .route("/mfa/enroll", post(security::enroll))
        .route("/mfa/confirm", post(security::confirm))
        .route("/mfa/disable", post(security::disable))
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            sessions::protect,
        ))
        .route("/setup", get(accounts::setup_status).post(accounts::setup))
        .route("/social/providers", get(social::status))
        .route("/social/{provider}/start", post(social::start))
        .route("/social/{provider}/callback", get(social::callback))
        .route("/sign-in", post(accounts::sign_in))
        .route("/sign-in/verify", post(login::verify))
        .route("/sign-in/cancel", post(login::cancel))
        .route("/reset-password", post(accounts::reset_password))
        .route("/accept-invitation", post(organizations::accept))
        .route("/decline-invitation", post(organization_lists::decline))
        .layer(DefaultBodyLimit::max(16 * 1024))
}

pub(super) fn token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}
pub(super) fn digest(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}
pub(super) fn invalid() -> ApiError {
    ApiError(
        axum::http::StatusCode::UNAUTHORIZED,
        "Invalid credentials or verification code.",
    )
}
pub(super) fn forbidden() -> ApiError {
    ApiError(
        axum::http::StatusCode::FORBIDDEN,
        "You do not have permission for this action.",
    )
}
pub(super) fn bad(message: &'static str) -> ApiError {
    ApiError(axum::http::StatusCode::UNPROCESSABLE_ENTITY, message)
}
pub(super) fn internal() -> ApiError {
    ApiError(
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        "Authentication operation failed.",
    )
}
pub(super) async fn log(
    tx: &mut sqlx::PgConnection,
    user: uuid::Uuid,
    org: uuid::Uuid,
    action: &str,
) -> Result<(), ApiError> {
    record(tx, user, org, action, None).await
}
pub(super) async fn log_target(
    tx: &mut sqlx::PgConnection,
    user: uuid::Uuid,
    org: uuid::Uuid,
    action: &str,
    target: uuid::Uuid,
) -> Result<(), ApiError> {
    record(tx, user, org, action, Some(target)).await
}
async fn record(
    tx: &mut sqlx::PgConnection,
    user: uuid::Uuid,
    org: uuid::Uuid,
    action: &str,
    target: Option<uuid::Uuid>,
) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id) VALUES($1,$2,$3,$4,$5)")
        .bind(uuid::Uuid::new_v4())
        .bind(user)
        .bind(org)
        .bind(action)
        .bind(target)
        .execute(tx)
        .await?;
    Ok(())
}

// Git provider writes share the administrative authorization lock and audit snapshots.
pub(crate) async fn authorize_git_provider(
    tx: &mut sqlx::PgConnection,
    id: &Identity,
) -> Result<(), ApiError> {
    management::authorize(tx, id, "manager").await.map(|_| ())
}
pub(crate) async fn audit_git_provider(
    tx: &mut sqlx::PgConnection,
    id: &Identity,
    action: &str,
    target: uuid::Uuid,
) -> Result<(), ApiError> {
    log_target(tx, id.user_id, id.organization_id, action, target).await
}

pub(crate) async fn authorize_scan_override(
    conn: &mut sqlx::PgConnection,
    id: &Identity,
    platform: bool,
) -> Result<(), ApiError> {
    management::authorize(conn, id, if platform { "platform" } else { "manager" })
        .await
        .map(|_| ())
}
