CREATE TABLE auth_social_accounts (
 provider TEXT NOT NULL CHECK(provider IN ('google','github')),
 user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
 email TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,provider),
 UNIQUE(provider,subject)
);
CREATE TABLE auth_social_flows (
 provider TEXT NOT NULL CHECK(provider IN ('google','github')),
 id UUID PRIMARY KEY,
 state_hash TEXT NOT NULL UNIQUE,
 browser_hash TEXT NOT NULL,
 verifier_cipher BYTEA NOT NULL,
 nonce_hash TEXT NOT NULL,
 settings_revision BIGINT NOT NULL,
 user_id UUID REFERENCES auth_users(id) ON DELETE CASCADE,
 session_id UUID REFERENCES auth_sessions(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '10 minutes',
 CHECK ((user_id IS NULL)=(session_id IS NULL))
);
CREATE INDEX auth_social_flows_expiry ON auth_social_flows(expires_at);
ALTER TABLE auth_sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password' CHECK(auth_method IN ('password','google','github'));
ALTER TABLE auth_login_challenges ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password' CHECK(auth_method IN ('password','google','github'));
