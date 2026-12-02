-- Nexora Books cloud schema (P-300). Business tables only — no DML, no platform
-- objects. The platform generates the private access policies for a function_backend
-- site, so this file declares no policies of its own.
--
-- Accounts and sessions are owned by the Function (the site's own login, so a public
-- demo host can still hand each visitor a private workspace):
--   users            — the canonical account name plus the PBKDF2 material only.
--   sessions         — the SHA-256 digest of an opaque token, never the token itself.
--   auth_limiter     — one row per (scope:account) fixed window; the unique key is
--                      what makes the concurrent increment atomic.
--   workspaces       — one JSON document per account, guarded by an integer row
--                      version so a second device cannot overwrite the first.

CREATE TABLE app.users (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  email text,
  password_salt text NOT NULL,
  password_hash text NOT NULL,
  password_iterations integer NOT NULL,
  created_at timestamptz NOT NULL,
  email_verified_at timestamptz
);

CREATE TABLE app.sessions (
  token_digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.users (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

-- Supports the retention sweep over a user's expired sessions; the digest lookup
-- above is already served by the primary key.
CREATE INDEX sessions_user_expires_idx ON app.sessions (user_id, expires_at);

CREATE TABLE app.auth_limiter (
  key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  attempt_count integer NOT NULL
);

-- One live reset link per request; only the digest of the token is stored and the
-- row is deleted when the link is used, replaced, or expires.
CREATE TABLE app.password_resets (
  token_digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.users (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX password_resets_user_idx ON app.password_resets (user_id);

-- Email verification links follow the reset-link pattern: only the digest of a
-- single-use token is stored, and the row records the address it was sent to.
CREATE TABLE app.email_verifications (
  token_digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.users (id),
  email text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX email_verifications_user_idx ON app.email_verifications (user_id);

CREATE TABLE app.workspaces (
  user_id uuid PRIMARY KEY REFERENCES app.users (id),
  doc text NOT NULL,
  version integer NOT NULL,
  updated_at timestamptz NOT NULL
);
