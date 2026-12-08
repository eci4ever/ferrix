# Google and GitHub social login

Accept an organization invitation and create a password first. After signing in,
open **Security → Verification**, verify your password (and MFA if enabled), then
**Connected accounts** to connect Google or GitHub. Email matching never creates
or links an account. The immutable provider ID, scoped by provider, identifies a
previously linked account; its email is only connection metadata.

## Provider configuration

Verify the platform admin identity, then open **Platform → Settings → Social Login**.
Copy the displayed callback URLs. They derive from `FERRIX_AUTH_ORIGIN`, not the
incoming Host header. Production must use HTTPS. The frontend origin also proxies
the callback during local development; do not register the API port.

| Provider | Console setting | Production value |
| --- | --- | --- |
| Google Web application | Authorized JavaScript origins | `https://ferrix.nimfi.dev` |
| Google Web application | Authorized redirect URIs | `https://ferrix.nimfi.dev/api/v1/auth/social/google/callback` |
| GitHub OAuth App | Homepage URL | `https://ferrix.nimfi.dev` |
| GitHub OAuth App | Authorization callback URL | `https://ferrix.nimfi.dev/api/v1/auth/social/github/callback` |

For mac3 development, replace `https://ferrix.nimfi.dev` with
`http://127.0.0.1:5175`. Register separate clients for separate environments.
`localhost` and `127.0.0.1` are different origins. Configure Google's consent screen
and test users when the consent app remains in Testing.

Enter the provider client ID and secret, enable its login checkbox, then save.
Blank secret fields preserve saved credentials; removing an enabled provider's
secret requires disabling that provider in the same save. Secrets use the existing
encrypted Platform Settings storage and are never returned to browsers.

GitHub login uses an **OAuth App**, separate from the GitHub App for repository
access and deployment. Login requests only `read:user user:email`, verifies the
numeric user ID and requires a verified primary email, including private email.
Google requests `openid email` and validates the signed ID token, issuer,
audience, expiry, authorized presenter when present, nonce and verified email.

## Security and recovery

- Login is available only for explicitly linked accounts with valid organization
  membership; bans still apply. Invitation and password signup remain unchanged.
- Each callback uses a ten-minute, single-use state record, a browser-bound
  HttpOnly/SameSite cookie and PKCE S256. Google also uses an OIDC nonce.
  PKCE verifiers are encrypted; state, browser proof and nonce are stored as hashes.
- Linking requires the same live, recently password-verified session at start
  and callback. Changing provider settings invalidates pending callbacks.
- Social login still requires Ferrix MFA when enabled. A social session does not
  satisfy recent password verification for sensitive operations.
- Disconnect requires recent verification and ends that provider's sessions and
  pending MFA challenges. Password sessions and other provider links remain.
  Provider authorization grants can be revoked separately in provider settings.
- Disabling a provider prevents new OAuth flows without deleting links or ending
  already-issued Ferrix sessions. Password login is always available.
- Provider tokens are not persisted or sent to the frontend. Provider errors are
  replaced with a generic login error; callback query strings are excluded from
  Ferrix request traces. Reverse proxies must also avoid logging callback queries.

For failed login, use the password, check the intended linked provider, enabled
configuration, exact redirect URI, verified email and Google test-user access.
Restart an expired/interrupted flow from Ferrix in the same browser.

Provider references: [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect),
[GitHub OAuth authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps),
[GitHub email API](https://docs.github.com/en/rest/users/emails).
