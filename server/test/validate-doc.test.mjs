// Type inspection is log-only: it must never turn a legacy save into a 4xx.
// These tests pin both halves — the issues it reports, and the document it leaves
// untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  docTypeIssues,
  reportDocTypeIssues,
  validateDoc,
} from '../cloud/validate.mjs';

function captureWarnings(run) {
  const calls = [];
  const original = console.warn;
  console.warn = (...args) => calls.push(args);
  try {
    run();
  } finally {
    console.warn = original;
  }
  return calls;
}

const legacyDoc = () => ({
  schemaVersion: 1,
  clients: [{ id: 'cli_1', name: 'Legacy Traders' }],
  erpData: { cli_1: { vouchers: [] } },
  // A field this build has never written: unknown keys are not an error.
  migrationNote: { source: 'busy-2019' },
});

test('a valid legacy document passes untouched and silently', () => {
  const doc = legacyDoc();
  const warnings = captureWarnings(() => {
    assert.equal(validateDoc(doc), doc, 'the same object is stored');
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(docTypeIssues(doc), []);
});

test('a current document with every known slice passes silently', () => {
  const doc = {
    schemaVersion: 10,
    clients: [{
      id: 'cli_1',
      businessName: 'Sharma Electronics',
      ownerName: 'R. Sharma',
      credentials: { portalId: 'sharma', passwordDigest: 'x', dbName: 'sharma' },
    }],
    caFirms: [],
    companyGroups: [],
    plans: [],
    trialDays: 14,
    rules: [],
    template: { body: '' },
    settings: {},
    reminderLogs: [],
    erpData: {
      cli_1: {
        vouchers: [],
        ledgers: [],
        accounts: [],
        stockItems: [],
        masterLists: {},
        units: [],
        godowns: [],
        period: {},
        brs: {},
        features: {},
        config: {},
        periodLock: {},
      },
    },
    erpSession: null,
    adminSession: null,
    caFirmSession: null,
    impersonation: null,
    invoices: [],
    paymentMethods: [],
    billingEvents: [],
    tickets: [],
  };
  const warnings = captureWarnings(() => validateDoc(doc));
  assert.deepEqual(warnings, []);
  assert.deepEqual(docTypeIssues(doc), []);
});

test('type mismatches are reported by path', () => {
  const broken = {
    schemaVersion: 10,
    clients: [{ id: 'cli_1', name: 42 }, 'not-an-object'],
    plans: {},
    trialDays: '14',
    erpData: {
      cli_1: { vouchers: 'nope', period: [] },
      cli_2: 'not-a-dataset',
    },
  };

  const issues = docTypeIssues(broken);
  assert.deepEqual(issues.map((issue) => issue.path), [
    'clients[0].name',
    'clients[1]',
    'plans',
    'trialDays',
    'erpData.cli_1.vouchers',
    'erpData.cli_1.period',
    'erpData.cli_2',
  ]);
  assert.deepEqual(issues[0], { path: 'clients[0].name', expected: 'string', actual: 'number' });
  assert.deepEqual(issues[2], { path: 'plans', expected: 'array', actual: 'object' });
});

test('a type mismatch is a warning, never a rejection', () => {
  const broken = {
    schemaVersion: 10,
    clients: [{ id: 'cli_1', name: 42 }],
    plans: {},
    erpData: { cli_1: { vouchers: 'nope' } },
  };

  const warnings = captureWarnings(() => {
    assert.equal(validateDoc(broken), broken);
  });
  assert.equal(warnings.length, 1, 'one structured line per save');

  const payload = JSON.parse(warnings[0][0]);
  assert.equal(payload.event, 'workspace_document_type_warning');
  assert.equal(payload.code, 'invalid_document_type');
  assert.equal(payload.schemaVersion, 10);
  assert.equal(payload.issueCount, 3);
  assert.equal(payload.truncated, false);
  assert.deepEqual(payload.paths, ['clients[0].name', 'plans', 'erpData.cli_1.vouchers']);
  for (const issue of payload.issues) {
    assert.deepEqual(Object.keys(issue).sort(), ['actual', 'expected', 'path'], 'values are never logged');
  }
});

test('the reporter bounds the paths it logs but counts them all', () => {
  const broken = {
    schemaVersion: 10,
    clients: Array.from({ length: 30 }, (_, index) => ({ id: index })),
    erpData: {},
  };

  let issues;
  const warnings = captureWarnings(() => {
    issues = reportDocTypeIssues(broken);
  });
  assert.equal(issues.length, 30);
  assert.equal(warnings.length, 1);
  const payload = JSON.parse(warnings[0][0]);
  assert.equal(payload.issueCount, 30);
  assert.equal(payload.truncated, true);
  assert.equal(payload.paths.length, 25);
});

test('shape violations still throw; only types are warning-only', () => {
  assert.throws(() => validateDoc([]), { status: 400 });
  assert.throws(() => validateDoc({ clients: [] }), { status: 400 });
  assert.throws(() => validateDoc({ schemaVersion: 10, clients: [], erpData: null }), { status: 400 });
});
