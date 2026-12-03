-- Nexora Books cloud schema, SQLite edition (VPS deployment of the same application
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
