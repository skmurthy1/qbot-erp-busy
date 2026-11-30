import { describe, expect, it } from 'vitest';
import type { CompanyOperator } from '@/types/erp';
import { normalizeDataset } from '@/lib/dataset';
import { allowedOperations } from './voucherLifecycle';
import {
  ROLE_RIGHTS,
  can,
  defaultOperators,
  digestPin,
  findOperator,
  gateOperations,
  operatorRights,
  ownersOf,
  pinMatches,
  pinProblems,
  securityPosture,
} from './security';

function operator(patch: Partial<CompanyOperator> & { pin?: string } = {}): CompanyOperator {
  const { pin = '1234', ...rest } = patch;
  const loginId = rest.loginId ?? 'entry';
  return {
    id: 'opr-1',
    name: 'Ravi Kumar',
    loginId,
    pinDigest: digestPin(pin, loginId),
    role: 'data_entry',
    active: true,
    createdAt: '2026-04-01',
    ...rest,
  };
}

describe('role defaults and overrides (P-210)', () => {
  it('gives the owner everything and the auditor only reading', () => {
    expect(operatorRights(operator({ role: 'owner' })).has('security.manage')).toBe(true);
    const audit = operatorRights(operator({ role: 'auditor' }));
    expect(audit.has('reports.view')).toBe(true);
    expect(audit.has('voucher.create')).toBe(false);
    expect(ROLE_RIGHTS.manager.includes('security.manage')).toBe(false);
  });

  it('adds a grant on top of the role and lets a denial beat the role', () => {
    const granted = operator({ role: 'data_entry', allow: ['reports.view'] });
    expect(can(granted, 'reports.view')).toBe(true);
    const stripped = operator({ role: 'accountant', deny: ['data.export'] });
    expect(can(stripped, 'data.export')).toBe(false);
    // A denial wins even when the same token is listed as a grant.
    const both = operator({ role: 'accountant', allow: ['data.export'], deny: ['data.export'] });
    expect(can(both, 'data.export')).toBe(false);
  });

  it('treats a switched-off operator as having no rights at all', () => {
    expect(can(operator({ role: 'owner', active: false }), 'voucher.create')).toBe(false);
  });

  it('leaves a company with no recorded operator unrestricted', () => {
    expect(can(null, 'security.manage')).toBe(true);
    expect(can(undefined, 'voucher.delete')).toBe(true);
  });
});

describe('operator logins (P-211)', () => {
  it('stores only a digest and matches the PIN against the login id', () => {
    const op = operator({ loginId: 'accounts', pin: 'Books#91' });
    expect(op.pinDigest).not.toContain('Books');
    expect(pinMatches(op, 'Books#91')).toBe(true);
    // The same PIN under another login is a different digest.
    expect(digestPin('Books#91', 'accounts')).not.toBe(digestPin('Books#91', 'entry'));
    expect(pinMatches(op, 'books#91')).toBe(false);
  });

  it('finds an operator by id or by login id in any case', () => {
    const list = [operator({ id: 'a', loginId: 'Owner' })];
    expect(findOperator(list, 'a')?.id).toBe('a');
    expect(findOperator(list, ' owner ')?.id).toBe('a');
    expect(findOperator(list, 'nope')).toBeUndefined();
  });

  it('rejects the PINs a staff member would actually pick', () => {
    expect(pinProblems('12')).toContain('At least four characters.');
    expect(pinProblems('1111')).toContain('Not the same character over and over.');
    expect(pinProblems('1234')).toContain('Not a keyboard or number run.');
    expect(pinProblems('entry', 'entry')).toContain('Not the login id itself.');
    expect(pinProblems('Books#91', 'accounts')).toEqual([]);
  });

  it('starts a new company with an owner who can lock the books', () => {
    const roster = defaultOperators('Sanjay Mehta', 'NXR101', '2026-04-01');
    expect(roster.map((row) => row.role)).toEqual(['owner', 'data_entry']);
    expect(can(roster[0], 'period.lock')).toBe(true);
    expect(can(roster[1], 'period.lock')).toBe(false);
  });
});

describe('the security summary', () => {
  it('flags an empty roster and stops there', () => {
    expect(securityPosture([])).toEqual([
      expect.objectContaining({ id: 'no_operators', severity: 'warn' }),
    ]);
  });

  it('names every risk a CA would ask about', () => {
    const rows = securityPosture(
      [
        operator({ id: 'o1', name: 'Owner One', loginId: 'owner', role: 'owner' }),
        operator({
          id: 'o2',
          name: 'Deleter',
          loginId: 'owner',
          role: 'accountant',
          allow: ['voucher.delete'],
        }),
        operator({
          id: 'o3',
          name: 'Sleeping clerk',
          loginId: 'clerk',
          role: 'data_entry',
          lastSeenAt: '2026-01-01T09:00:00.000Z',
        }),
      ],
      { today: '2026-11-17' },
    );
    const ids = rows.map((row) => row.id);
    expect(ids).toContain('duplicate_login_owner');
    expect(ids).toContain('weak_pin_o1');
    expect(ids).toContain('unchecked_delete_o2');
    expect(ids).toContain('stale_o3');
    expect(ownersOf([operator({ role: 'owner' })])).toHaveLength(1);
  });

  it('says so when the whole roster is switched off', () => {
    expect(securityPosture([operator({ active: false })])).toEqual([
      expect.objectContaining({ id: 'all_inactive', severity: 'error' }),
      expect.objectContaining({ id: 'no_owner', severity: 'error' }),
    ]);
  });
});

describe('day-book actions against operator rights (P-210)', () => {
  it('leaves the lifecycle answer untouched on the company login', () => {
    expect(gateOperations(allowedOperations('saved'), null)).toEqual(allowedOperations('saved'));
  });

  it('a data-entry operator may create but not alter, delete, post or approve', () => {
    const ops = gateOperations(allowedOperations('saved'), operator({ role: 'data_entry' }));
    expect(ops).toMatchObject({
      edit: false,
      delete: false,
      void: false,
      reverse: false,
      submit: true,
      repeat: true,
      unpost: false,
      approve: false,
    });
  });

  it('an accountant works entries but has no approval or deletion right', () => {
    const ops = gateOperations(
      allowedOperations('needs_review', { canApprove: true }),
      operator({ role: 'accountant' }),
    );
    expect(ops).toMatchObject({ edit: true, submit: true, approve: false, reject: false });
  });

  it('a manager keeps every button a state allows', () => {
    const state = allowedOperations('draft');
    expect(gateOperations(state, operator({ role: 'manager' }))).toEqual(state);
  });

  it('a switched-off operator loses every button', () => {
    const ops = gateOperations(
      allowedOperations('draft'),
      operator({ role: 'owner', active: false }),
    );
    expect(Object.values(ops)).toEqual(new Array(Object.keys(ops).length).fill(false));
  });

  it('one denial switches off exactly the button that needs it', () => {
    const ops = gateOperations(
      allowedOperations('draft'),
      operator({ role: 'manager', deny: ['voucher.post'] }),
    );
    expect(ops).toMatchObject({ edit: true, delete: true, post: false });
  });
});

describe('books written before operators existed', () => {
  it('reads back an empty roster instead of inventing one', () => {
    const legacy = normalizeDataset({ vouchers: [] }, '2026-11-17');
    expect(legacy.operators).toEqual([]);
  });

  it('keeps a stored roster and repairs the fields the form owns', () => {
    const round = normalizeDataset(
      { operators: [{ id: 'o1', name: 'A', loginId: 'a', pinDigest: 'x', role: 'auditor', active: true, createdAt: '2026-04-01' }] },
      '2026-11-17',
    );
    expect(round.operators[0]).toMatchObject({ active: true, allow: [], deny: [] });
  });
});
