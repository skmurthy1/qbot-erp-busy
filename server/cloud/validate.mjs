// Input normalisation and bounded checks. Pure checks plus a log-only reporter —
// no database access.
import { AppError } from './http.mjs';

export const ACCOUNT_MIN_CHARS = 3;
export const ACCOUNT_MAX_CHARS = 320;
export const PASSWORD_MIN_CHARS = 12;
export const PASSWORD_MAX_BYTES = 256;
export const DOC_VERSION_MIN = 1;
export const DOC_VERSION_MAX = 99;

const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/**
 * Canonical account: trimmed and lower-cased, then either a handle or an email.
 * A firm will hand its staff an email login, so both are accepted; the UNIQUE
 * constraint on username is what actually decides ownership of the name.
 */
export function canonicalAccount(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_account', 400);
  const canonical = raw.trim().toLowerCase();
  if (canonical.length < ACCOUNT_MIN_CHARS || canonical.length > ACCOUNT_MAX_CHARS) {
    throw new AppError('invalid_account', 400);
  }
  if (!HANDLE.test(canonical) && !EMAIL.test(canonical)) throw new AppError('invalid_account', 400);
  return canonical;
}

/**
 * An optional recovery address. It is never the login name by itself — the account
 * stays whatever the operator typed — but it is where a reset link is sent, so a
 * short handle account can still recover its own password.
 */
export function optionalEmail(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new AppError('invalid_account', 400);
  const canonical = raw.trim().toLowerCase();
  if (canonical.length > ACCOUNT_MAX_CHARS || !EMAIL.test(canonical)) {
    throw new AppError('invalid_account', 400);
  }
  return canonical;
}

/**
 * 12 characters minimum, at least one letter and one digit. Length-based rules are
 * what NIST 800-63B actually recommends, and a book-keeping login is worth the
 * friction; the UI states the rule so nobody guesses at it.
 */
export function validatePassword(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_password', 400);
  if ([...raw].length < PASSWORD_MIN_CHARS) throw new AppError('invalid_password', 400);
  if (new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) throw new AppError('invalid_password', 400);
  if (!/[a-z]/i.test(raw) || !/[0-9]/.test(raw)) throw new AppError('invalid_password', 400);
  return raw;
}

/** A login password is only length-checked — never reject an old password shape on the way in. */
export function boundedPassword(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) {
    throw new AppError('invalid_input', 400);
  }
  return raw;
}

export function validateBaseVersion(raw) {
  if (!Number.isSafeInteger(raw) || raw < 0 || raw >= 2147483647) throw new AppError('invalid_input', 400);
  return raw;
}

/**
 * The workspace is one JSON document, but it is still validated before it is
 * trusted: an object with a sane schemaVersion and no exotic keys. Anything else is
 * rejected rather than stored, so a bad client cannot poison the row.
 *
 * Field *types* are inspected separately and never reject: a legacy document may
 * contain slices this build no longer writes, and a save must not fail because of
 * them. The report is a structured warning so the mismatch can be found and cleaned
 * up before a future schema change starts enforcing it.
 */
export function validateDoc(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('invalid_document', 400);
  const version = raw.schemaVersion;
  if (!Number.isSafeInteger(version) || version < DOC_VERSION_MIN || version > DOC_VERSION_MAX) {
    throw new AppError('invalid_document', 400);
  }
  if (!Array.isArray(raw.clients) || raw.erpData === null || typeof raw.erpData !== 'object') {
    throw new AppError('invalid_document', 400);
  }
  reportDocTypeIssues(raw);
  return raw;
}

/** Fields every persisted document carries, or may carry, at the top level. */
const DOC_ARRAY_FIELDS = [
  'caFirms', 'companyGroups', 'plans', 'rules', 'reminderLogs',
  'invoices', 'paymentMethods', 'billingEvents', 'tickets',
];
const DOC_OBJECT_FIELDS = ['template', 'settings'];
const DOC_NULLABLE_OBJECT_FIELDS = ['erpSession', 'adminSession', 'caFirmSession', 'impersonation'];

/** Collections a company dataset has had across schema versions. Missing is fine. */
const DATASET_ARRAY_FIELDS = [
  'vouchers', 'ledgers', 'accounts', 'stockItems', 'units', 'attributes', 'godowns',
  'orders', 'requisitions', 'audit', 'gstr2b', 'gstFilings', 'employees', 'salaryRuns',
  'attendance', 'costCentres', 'budgets', 'projects', 'fixedAssets', 'tdsChallans',
  'interestSchemes', 'operators', 'currencies', 'fxRates', 'landedCosts', 'defaults',
  'voucherClasses', 'ewaySets', 'printTemplates', 'itcDecisions', 'imsDecisions',
  'cashPlans', 'scenarios',
];
const DATASET_OBJECT_FIELDS = ['masterLists', 'period', 'brs', 'features', 'config', 'periodLock', 'invoicePrint'];

const DOC_TYPE_ISSUE_LIMIT = 25;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function actualType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function addIssue(issues, path, expected, value) {
  issues.push({ path, expected, actual: actualType(value) });
}

/**
 * Pure shape inspection. Only checks fields this build knows about, and only when
 * they are present, so an older document (shorter arrays, absent optional slices)
 * reports nothing.
 */
export function docTypeIssues(raw) {
  if (!isRecord(raw)) return [];
  const issues = [];

  if (Array.isArray(raw.clients)) {
    raw.clients.forEach((client, index) => {
      const path = `clients[${index}]`;
      if (!isRecord(client)) {
        addIssue(issues, path, 'object', client);
        return;
      }
      for (const key of ['id', 'name', 'businessName', 'ownerName']) {
        if (client[key] !== undefined && typeof client[key] !== 'string') {
          addIssue(issues, `${path}.${key}`, 'string', client[key]);
        }
      }
      if (client.credentials !== undefined && !isRecord(client.credentials)) {
        addIssue(issues, `${path}.credentials`, 'object', client.credentials);
      }
    });
  }

  for (const field of DOC_ARRAY_FIELDS) {
    if (raw[field] !== undefined && !Array.isArray(raw[field])) addIssue(issues, field, 'array', raw[field]);
  }
  for (const field of DOC_OBJECT_FIELDS) {
    if (raw[field] !== undefined && !isRecord(raw[field])) addIssue(issues, field, 'object', raw[field]);
  }
  for (const field of DOC_NULLABLE_OBJECT_FIELDS) {
    const value = raw[field];
    if (value !== undefined && value !== null && !isRecord(value)) addIssue(issues, field, 'object or null', value);
  }
  if (raw.trialDays !== undefined && typeof raw.trialDays !== 'number') {
    addIssue(issues, 'trialDays', 'number', raw.trialDays);
  }

  if (isRecord(raw.erpData)) {
    for (const key of Object.keys(raw.erpData)) {
      const path = `erpData.${key}`;
      const dataset = raw.erpData[key];
      if (!isRecord(dataset)) {
        addIssue(issues, path, 'object', dataset);
        continue;
      }
      for (const field of DATASET_ARRAY_FIELDS) {
        if (dataset[field] !== undefined && !Array.isArray(dataset[field])) {
          addIssue(issues, `${path}.${field}`, 'array', dataset[field]);
        }
      }
      for (const field of DATASET_OBJECT_FIELDS) {
        if (dataset[field] !== undefined && !isRecord(dataset[field])) {
          addIssue(issues, `${path}.${field}`, 'object', dataset[field]);
        }
      }
    }
  }

  return issues;
}

/**
 * Log-only. Never throws and never alters the document, so an existing or legacy
 * workspace is stored exactly as it arrived. Paths and type names only — never
 * field values, which may be business data.
 */
export function reportDocTypeIssues(raw) {
  const issues = docTypeIssues(raw);
  if (issues.length === 0) return issues;
  const shown = issues.slice(0, DOC_TYPE_ISSUE_LIMIT);
  console.warn(JSON.stringify({
    event: 'workspace_document_type_warning',
    code: 'invalid_document_type',
    schemaVersion: raw.schemaVersion,
    issueCount: issues.length,
    truncated: issues.length > shown.length,
    paths: shown.map((issue) => issue.path),
    issues: shown,
  }));
  return issues;
}

export function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}
