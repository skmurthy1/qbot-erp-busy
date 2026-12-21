-- CloudBills cloud schema, SQLite edition (VPS deployment of the same application
-- that runs in server/cloud). Identical tables and columns to the platform schema,
-- minus the `app.` schema prefix that SQLite does not implement.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  email_verified_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS sessions_user_expires_idx ON sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS auth_limiter (
  key TEXT PRIMARY KEY,
  window_started_at TEXT NOT NULL,
  attempt_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  doc TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets (user_id);

CREATE TABLE IF NOT EXISTS email_verifications (
  token_digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX IF NOT EXISTS email_verifications_user_idx ON email_verifications (user_id);

-- The Account Master projection. The workspace document stays the book of record;
-- this table is rebuilt from it on every save so accounts are queryable in SQL and
-- survive independently of the JSON payload. Only name and group are required.
CREATE TABLE IF NOT EXISTS account_masters (
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  ledger_group TEXT NOT NULL,
  alias TEXT,
  print_name TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  opening_type TEXT NOT NULL DEFAULT 'dr',
  previous_year_balance REAL,
  previous_year_type TEXT,
  address1 TEXT,
  address2 TEXT,
  address3 TEXT,
  address4 TEXT,
  country TEXT,
  state TEXT,
  state_code TEXT,
  dealer_type TEXT,
  gstin TEXT,
  aadhaar_no TEXT,
  tin TEXT,
  ward TEXT,
  it_pan TEXT,
  email TEXT,
  mobile TEXT,
  whatsapp TEXT,
  tel TEXT,
  fax TEXT,
  contact_person TEXT,
  transport TEXT,
  station TEXT,
  pin_code TEXT,
  distance_km REAL,
  cst_no TEXT,
  lst_no TEXT,
  lbt_no TEXT,
  ie_code TEXT,
  bank_name TEXT,
  bank_account_no TEXT,
  swift_code TEXT,
  ifsc_code TEXT,
  enable_email_query INTEGER NOT NULL DEFAULT 0,
  enable_sms_query INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  extra_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id, id)
);

CREATE INDEX IF NOT EXISTS account_masters_name_idx ON account_masters (user_id, name);

-- Operator credentials (server-side permission work, phases 0–3). The workspace
-- document keeps the roster for display; this table is the authority a future
-- enforcement flag will read. Legacy 16-hex FNV digests are stored as fnv16$… and
-- upgraded to PBKDF2 on the first successful unlock, because the PIN itself is
-- needed to derive the stronger hash.
CREATE TABLE IF NOT EXISTS operator_credentials (
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  login_id TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_algo TEXT NOT NULL,
  legacy_digest TEXT,
  pin_is_default INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  allow_json TEXT NOT NULL DEFAULT '[]',
  deny_json TEXT NOT NULL DEFAULT '[]',
  rights_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT,
  PRIMARY KEY (user_id, client_id, operator_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS operator_credentials_login_idx
  ON operator_credentials (user_id, client_id, login_id);

-- A PIN unlock is a short-lived capability, bound to one account session and one
-- company. It grants nothing while PERMISSIONS_ENFORCE is off; the row exists so
-- the shadow decision can name the person and the future gate can check it.
CREATE TABLE IF NOT EXISTS operator_sessions (
  token_digest TEXT PRIMARY KEY,
  account_session_digest TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  rights_version INTEGER NOT NULL,
  issued_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  fresh_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS operator_sessions_account_idx
  ON operator_sessions (user_id, client_id, operator_id);
CREATE INDEX IF NOT EXISTS operator_sessions_account_session_idx
  ON operator_sessions (account_session_digest);

-- Shadow decisions: one row per save that classified at least one change. While
-- enforcement is off a denial here is advisory evidence, never a blocked write.
CREATE TABLE IF NOT EXISTS permission_decisions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT,
  operator_id TEXT,
  operator_name TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  required_json TEXT NOT NULL,
  missing_json TEXT NOT NULL,
  would_deny INTEGER NOT NULL,
  enforcement INTEGER NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS permission_decisions_user_at_idx
  ON permission_decisions (user_id, at);

-- Per-company enforcement settings. All zero by default: nothing is denied until an
-- owner opts in after the shadow evidence has been reviewed.
CREATE TABLE IF NOT EXISTS client_security (
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  enforce_operators INTEGER NOT NULL DEFAULT 0,
  idle_minutes INTEGER NOT NULL DEFAULT 15,
  fresh_auth_minutes INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id)
);

-- Documents uploaded into a voucher (PDF, Word, images). The row indexes a file under
-- data/intake; the digest makes a re-upload idempotent, and the original name is what
-- the operator sees. Files are read only by their owner's session.
CREATE TABLE IF NOT EXISTS intake_files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, client_id, sha256)
);

CREATE INDEX IF NOT EXISTS intake_files_company_idx
  ON intake_files (user_id, client_id, created_at);

-- Live Razorpay checkout. One row per order the server created with the gateway; the
-- signature check always uses the order_id stored here, never one the browser sent.
CREATE TABLE IF NOT EXISTS billing_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  order_id TEXT NOT NULL UNIQUE,
  payment_id TEXT,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  plan_tier TEXT NOT NULL,
  cycle TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',
  created_at TEXT NOT NULL,
  paid_at TEXT
);

CREATE INDEX IF NOT EXISTS billing_orders_user_idx ON billing_orders (user_id, created_at);
