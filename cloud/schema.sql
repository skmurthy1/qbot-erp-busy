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

-- Account Master projection: the workspace JSON remains the book of record, and this
-- table is rebuilt from it on each save so a party can be queried in SQL. Name and
-- group are the only required business fields.
CREATE TABLE IF NOT EXISTS app.account_masters (
  user_id uuid NOT NULL REFERENCES app.users (id),
  client_id text NOT NULL,
  id text NOT NULL,
  name text NOT NULL,
  ledger_group text NOT NULL,
  alias text,
  print_name text,
  opening_balance double precision NOT NULL DEFAULT 0,
  opening_type text NOT NULL DEFAULT 'dr',
  previous_year_balance double precision,
  previous_year_type text,
  address1 text,
  address2 text,
  address3 text,
  address4 text,
  country text,
  state text,
  state_code text,
  dealer_type text,
  gstin text,
  aadhaar_no text,
  tin text,
  ward text,
  it_pan text,
  email text,
  mobile text,
  whatsapp text,
  tel text,
  fax text,
  contact_person text,
  transport text,
  station text,
  pin_code text,
  distance_km double precision,
  cst_no text,
  lst_no text,
  lbt_no text,
  ie_code text,
  bank_name text,
  bank_account_no text,
  swift_code text,
  ifsc_code text,
  enable_email_query boolean NOT NULL DEFAULT false,
  enable_sms_query boolean NOT NULL DEFAULT false,
  notes text,
  extra_json text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, client_id, id)
);

CREATE INDEX account_masters_name_idx ON app.account_masters (user_id, name);

CREATE TABLE app.operator_credentials (
  user_id uuid NOT NULL REFERENCES app.users (id),
  client_id text NOT NULL,
  operator_id text NOT NULL,
  login_id text NOT NULL,
  pin_hash text NOT NULL,
  pin_algo text NOT NULL,
  legacy_digest text,
  pin_is_default boolean NOT NULL DEFAULT false,
  role text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  allow_json text NOT NULL DEFAULT '[]',
  deny_json text NOT NULL DEFAULT '[]',
  rights_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  PRIMARY KEY (user_id, client_id, operator_id)
);

CREATE UNIQUE INDEX operator_credentials_login_idx
  ON app.operator_credentials (user_id, client_id, login_id);

CREATE TABLE app.operator_sessions (
  token_digest text PRIMARY KEY,
  account_session_digest text NOT NULL,
  user_id uuid NOT NULL REFERENCES app.users (id),
  client_id text NOT NULL,
  operator_id text NOT NULL,
  rights_version integer NOT NULL,
  issued_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  fresh_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX operator_sessions_account_idx
  ON app.operator_sessions (user_id, client_id, operator_id);
CREATE INDEX operator_sessions_account_session_idx
  ON app.operator_sessions (account_session_digest);

CREATE TABLE app.permission_decisions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.users (id),
  client_id text,
  operator_id text,
  operator_name text,
  action text NOT NULL,
  entity text,
  required_json text NOT NULL,
  missing_json text NOT NULL,
  would_deny boolean NOT NULL,
  enforcement boolean NOT NULL,
  at timestamptz NOT NULL
);

CREATE INDEX permission_decisions_user_at_idx ON app.permission_decisions (user_id, at);

CREATE TABLE app.client_security (
  user_id uuid NOT NULL REFERENCES app.users (id),
  client_id text NOT NULL,
  enforce_operators boolean NOT NULL DEFAULT false,
  idle_minutes integer NOT NULL DEFAULT 15,
  fresh_auth_minutes integer NOT NULL DEFAULT 5,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
