import { describe, expect, it } from 'vitest';
import type { ISODate } from '@/types/admin';
import type { AuditEntry, ErpDataset, LedgerAccount, Voucher } from '@/types/erp';
import { emptyDataset } from '@/lib/dataset';
import {
  ENTRY_MODES,
  LIFECYCLE_RULES,
  STATE_LABEL,
  WARNING_MATRIX,
  alterationCount,
  alterDiff,
  allowedOperations,
  approvalQueue,
  canDelete,
  copyOfVoucher,
  countsInReturns,
  deleteReasonProblem,
  deriveState,
  duplicateNumber,
  editConflict,
  evaluateGates,
  filedPeriodGate,
  isPostDatedVoucher,
  lifecycleRule,
  mirrorVoucher,
  narrationLibrary,
  nextFreeNumber,
  periodLockGate,
  periodLockOwner,
  reversalSchedule,
  sameInvoiceMatches,
  seriesPrefix,
  UndoStack,
  type DraftLike,
  type LifecycleState,
} from '@/lib/voucherLifecycle';

const TODAY = '2026-11-26' as ISODate;

function voucher(patch: Partial<Voucher> & { id: string }): Voucher {
  return {
    clientId: 'cl-1',
    number: `1`,
    type: 'sales',
    date: '2026-11-10',
    partyName: 'Alpha Traders',
    lines: [{ ledgerName: 'Sales-Alpha', taxable: 1000, gstRate: 18 }],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-11-10T09:00:00.000Z',
    status: 'posted',
    ...patch,
  };
}

function datasetWith(patch: Partial<ErpDataset> = {}): ErpDataset {
  return { ...emptyDataset(TODAY), ...patch };
}

function draft(patch: Partial<DraftLike> = {}): DraftLike {
  return {
    type: 'sales',
    number: '7',
    date: '2026-11-20',
    partyName: 'Alpha Traders',
    subtotal: 1000,
    tax: 180,
    total: 1180,
    lines: [{ ledgerName: 'Sales-Alpha', taxable: 1000, gstRate: 18, hsn: '6109' }],
    ...patch,
  };
}

describe('lifecycle table (§17.3)', () => {
  it('carries all seven canonical states, each cited to the chapter', () => {
    expect(LIFECYCLE_RULES.map((rule) => rule.state)).toEqual([
      'draft',
      'saved',
      'needs_review',
      'approved',
      'locked',
      'reversed',
      'void',
    ]);
    for (const rule of LIFECYCLE_RULES) {
      expect(rule.sourceRef).toMatch(/^§17\.3 line 18\d\d$/);
      expect(rule.means.length).toBeGreaterThan(8);
      expect(rule.allowed.length).toBeGreaterThan(4);
      expect(rule.storage.length).toBeGreaterThan(3);
    }
  });

  it('is the only place the operations are decided (SPEC-123 stricter reading)', () => {
    expect(allowedOperations('draft')).toMatchObject({ edit: true, delete: true, submit: true, approve: false });
    expect(allowedOperations('saved').delete).toBe(true);
    expect(allowedOperations('approved').delete).toBe(false);
    expect(allowedOperations('approved').reverse).toBe(true);
    expect(allowedOperations('locked')).toMatchObject({ edit: false, delete: false, reverse: false });
    expect(allowedOperations('void')).toMatchObject({ edit: false, delete: false });
    expect(allowedOperations('needs_review').approve).toBe(false);
    expect(allowedOperations('needs_review', { canApprove: true }).approve).toBe(true);
    expect(allowedOperations('needs_review', { canApprove: true }).reject).toBe(true);
  });

  it('states that a needs_review invoice never reaches a return, and a draft never reaches reports', () => {
    const needsReview = lifecycleRule('needs_review');
    expect(needsReview.inReturns).toContain('never appear in a GSTR-1 export');
    expect(lifecycleRule('draft').inReturns).toBe('no');
    expect(lifecycleRule('saved').inReturns).toBe('yes');
    expect(lifecycleRule('reversed').inReturns).toContain('net');
  });
});

describe('state derivation from the stored columns', () => {
  it('maps each stored status to the canonical name', () => {
    const base = datasetWith();
    expect(deriveState(base, voucher({ id: 'v1', status: 'draft' }), TODAY)).toBe('draft');
    expect(deriveState(base, voucher({ id: 'v2', status: 'posted' }), TODAY)).toBe('saved');
    expect(deriveState(base, voucher({ id: 'v3', status: 'approval' }), TODAY)).toBe('needs_review');
    expect(deriveState(base, voucher({ id: 'v4', status: 'unposted' }), TODAY)).toBe('reversed');
    expect(deriveState(base, voucher({ id: 'v5', deleted: true, deleteReason: 'dup entry' }), TODAY)).toBe('void');
    expect(
      deriveState(base, voucher({ id: 'v6', status: 'posted', approval: { requestedAt: '', requestedBy: 'a', decision: 'approved' } }), TODAY),
    ).toBe('approved');
    expect(deriveState(base, voucher({ id: 'v7', posting: false, status: 'draft' }), TODAY)).toBe('draft');
  });

  it('reads a locked period as the locked state, not as editable (TC-065)', () => {
    const locked = datasetWith({ periodLock: { mode: 'periodic', tillDate: '2026-11-15' } });
    expect(deriveState(locked, voucher({ id: 'v8', date: '2026-11-05' }), TODAY)).toBe('locked');
    expect(deriveState(locked, voucher({ id: 'v9', date: '2026-11-12' }), TODAY)).toBe('locked');
    expect(deriveState(locked, voucher({ id: 'v10', date: '2026-11-20' }), TODAY)).toBe('saved');
    const filed = datasetWith({ gstFilings: [{ period: '2026-09', gstr1: { filedAt: '2026-10-10T00:00:00.000Z', ackNumber: '120926000123456' } }] });
    expect(deriveState(filed, voucher({ id: 'v11', date: '2026-09-15' }), TODAY)).toBe('locked');
  });

  it('counts only book-affecting states in returns (TC-060)', () => {
    const base = datasetWith();
    expect(countsInReturns(voucher({ id: 'a', status: 'draft' }), base, TODAY)).toBe(false);
    expect(countsInReturns(voucher({ id: 'b', status: 'approval' }), base, TODAY)).toBe(false);
    expect(countsInReturns(voucher({ id: 'c', status: 'posted' }), base, TODAY)).toBe(true);
    expect(countsInReturns(voucher({ id: 'd', status: 'posted', approval: { requestedAt: '', requestedBy: 'a', decision: 'approved' } }), base, TODAY)).toBe(true);
    expect(countsInReturns(voucher({ id: 'e', deleted: true }), base, TODAY)).toBe(false);
  });

  it('labels every state for the badge (UI-300 region A)', () => {
    const states: LifecycleState[] = ['draft', 'saved', 'needs_review', 'approved', 'locked', 'reversed', 'void'];
    expect(states.every((state) => STATE_LABEL[state].length > 0)).toBe(true);
    expect(Object.keys(STATE_LABEL)).toHaveLength(7);
  });
});

describe('period lock and the filed-return wall (§18.6)', () => {
  it('names the lock owner and the date instead of a bare error (TC-068)', () => {
    const audit: AuditEntry[] = [
      {
        id: 'au-1',
        at: '2026-11-18T09:00:00.000Z',
        actor: 'Ravi (CA)',
        action: 'Period lock changed',
        entity: 'periodic lock',
        detail: 'Locked up to 2026-11-15',
      } as unknown as AuditEntry,
    ];
    const dataset = datasetWith({ periodLock: { mode: 'periodic', tillDate: '2026-11-15' }, audit });
    const gate = periodLockGate(dataset, '2026-11-02');
    expect(gate.blocked).toBe(true);
    expect(gate.owner).toBe('Ravi (CA)');
    expect(gate.note).toContain('Ravi (CA)');
    expect(gate.note).toContain('unlock request');
    expect(periodLockOwner(dataset)?.by).toBe('Ravi (CA)');
    expect(periodLockGate(dataset, '2026-11-20').blocked).toBe(false);
  });

  it('permanent locks everything and an editorial lock still blocks the covered dates', () => {
    expect(periodLockGate(datasetWith({ periodLock: { mode: 'permanent' } }), '2020-01-01').blocked).toBe(true);
    expect(periodLockGate(datasetWith({ periodLock: { mode: 'editorial', tillDate: '2026-03-31' } }), '2026-03-31').blocked).toBe(true);
    expect(periodLockGate(datasetWith({ periodLock: { mode: 'none' } }), '2026-03-31').blocked).toBe(false);
  });

  it('a back-dated entry after a filed return points at the amendment path, not a silent edit', () => {
    const dataset = datasetWith({
      gstFilings: [{ period: '2026-08', gstr3b: { filedAt: '2026-09-15T00:00:00.000Z', ackNumber: '120826999000111' } }],
    });
    const gate = filedPeriodGate(dataset, '2026-08-20');
    expect(gate.blocked).toBe(true);
    expect(gate.path).toContain('9A/9C');
    expect(gate.path).toContain('120826999000111');
    expect(filedPeriodGate(dataset, '2026-11-20').blocked).toBe(false);
    expect(filedPeriodGate(dataset, '2026-07-20').blocked).toBe(false);
  });
});

describe('numbering and duplicates (UI-335 / P-070, §17.4)', () => {
  it('allocates the next free number in the series and never reuses a live one', () => {
    const dataset = datasetWith({
      vouchers: [voucher({ id: 'v1', number: '1' }), voucher({ id: 'v2', number: '2' }), voucher({ id: 'v3', number: '4' })],
    });
    expect(nextFreeNumber(dataset, 'sales', TODAY)).toBe('SAL/2026-27/0005');
    expect(seriesPrefix('sales')).toBe('SAL');
    expect(duplicateNumber(dataset, 'sales', '2')?.id).toBe('v2');
    expect(duplicateNumber(dataset, 'sales', '2', 'v2')).toBeNull();
    expect(duplicateNumber(dataset, 'purchase', '2')).toBeNull();
  });

  it('finds a duplicate invoice only inside the 7-day window and for the same party', () => {
    const dataset = datasetWith({
      vouchers: [
        voucher({ id: 'v1', number: '1', date: '2026-11-18', partyName: 'Alpha Traders', total: 1180 }),
        voucher({ id: 'v2', number: '2', date: '2026-09-01', partyName: 'Alpha Traders', total: 1180 }),
        voucher({ id: 'v3', number: '3', date: '2026-11-19', partyName: 'Beta Traders', total: 1180 }),
        voucher({ id: 'v4', number: '4', date: '2026-11-19', partyName: 'Alpha Traders', total: 1185 }),
      ],
    });
    const hits = sameInvoiceMatches(dataset, { type: 'sales', partyName: 'alpha traders', date: '2026-11-20', total: 1180 });
    expect(hits.map((row) => row.number)).toEqual(['1']);
    expect(sameInvoiceMatches(dataset, { type: 'sales', partyName: 'Alpha Traders', date: '2026-11-20', total: 0 })).toEqual([]);
  });
});

describe('the save gate (§18.6 — only these may stop a save)', () => {
  const base = datasetWith();

  it('passes a clean voucher', () => {
    const findings = evaluateGates({ dataset: base, draft: draft(), today: TODAY, features: base.features, config: base.config });
    expect(findings.filter((row) => row.severity === 'error')).toEqual([]);
  });

  it('blocks when the voucher does not balance to the paisa', () => {
    const findings = evaluateGates({
      dataset: base,
      draft: draft({ total: 1179.97 }),
      today: TODAY,
      features: base.features,
      config: base.config,
    });
    const unbalanced = findings.find((row) => row.id === 'unbalanced');
    expect(unbalanced?.blocks).toBe(true);
    expect(unbalanced?.detail).toContain('paisa');
  });

  it('accepts a total that moved by the round-off it declares', () => {
    const findings = evaluateGates({
      dataset: base,
      draft: draft({ tax: 180.04, total: 1180, roundOff: -0.04 }),
      today: TODAY,
      features: base.features,
      config: base.config,
    });
    expect(findings.find((row) => row.id === 'unbalanced')).toBeUndefined();
  });

  it('blocks when the header tax disagrees with the line tax', () => {
    const findings = evaluateGates({
      dataset: base,
      draft: { ...draft(), subtotal: 1000, tax: 50, total: 1050 },
      today: TODAY,
      features: base.features,
      config: base.config,
    });
    expect(findings.find((row) => row.id === 'tax_lines')?.blocks).toBe(true);
  });

  it('blocks a duplicate number and offers the next free one', () => {
    const dataset = datasetWith({ vouchers: [voucher({ id: 'v1', number: '7' })] });
    const findings = evaluateGates({ dataset, draft: draft(), today: TODAY, features: dataset.features, config: dataset.config });
    const dupe = findings.find((row) => row.id === 'duplicate_number');
    expect(dupe?.blocks).toBe(true);
    expect(dupe?.fixLabel).toContain('Use SAL/2026-27/0008');
  });

  it('warns once about a duplicate invoice and goes quiet after acknowledgement', () => {
    const dataset = datasetWith({ vouchers: [voucher({ id: 'v1', number: '1', date: '2026-11-20', total: 1180 })] });
    const args = { dataset, draft: draft(), today: TODAY, features: dataset.features, config: dataset.config };
    expect(evaluateGates(args).find((row) => row.id === 'duplicate_invoice')?.blocks).toBe(false);
    expect(evaluateGates({ ...args, duplicateAcknowledged: true }).find((row) => row.id === 'duplicate_invoice')).toBeUndefined();
  });

  it('goes quiet on both duplicate checks when F12 turns duplication off', () => {
    const dataset = datasetWith({ vouchers: [voucher({ id: 'v1', number: '7', date: '2026-11-20', total: 1180 })] });
    const args = {
      dataset,
      draft: draft(),
      today: TODAY,
      features: dataset.features,
      config: { ...dataset.config, warnDuplicate: false },
    };
    const findings = evaluateGates(args);
    expect(findings.find((row) => row.id === 'duplicate_number')).toBeUndefined();
    expect(findings.find((row) => row.id === 'duplicate_invoice')).toBeUndefined();
    expect(evaluateGates({ ...args, config: dataset.config }).some((row) => row.id === 'duplicate_number')).toBe(true);
  });

  it('blocks a missing HSN only for an e-invoice-applicable firm', () => {
    const dataset = datasetWith();
    const withHsn = evaluateGates({
      dataset,
      draft: draft({ lines: [{ ledgerName: 'Sales', taxable: 1000, gstRate: 18 }] }),
      today: TODAY,
      features: dataset.features,
      config: dataset.config,
    }).find((row) => row.id === 'missing_hsn');
    expect(withHsn).toBeUndefined();
    expect(
      evaluateGates({
        dataset,
        draft: draft({ lines: [{ ledgerName: 'Sales', taxable: 1000, gstRate: 18 }] }),
        today: TODAY,
        features: { ...dataset.features, eInvoice: true },
        config: dataset.config,
      }).find((row) => row.id === 'missing_hsn')?.blocks,
    ).toBe(true);
  });

  it('treats negative stock as a config switch and credit overrun as a warning', () => {
    const dataset = datasetWith();
    const blocked = evaluateGates({
      dataset,
      draft: draft({ negatives: [{ item: 'Steel rod', shortfall: 4 }] }),
      today: TODAY,
      features: dataset.features,
      config: { ...dataset.config, blockNegativeStock: true },
    }).find((row) => row.id === 'negative_stock');
    expect(blocked?.blocks).toBe(true);
    const warned = evaluateGates({
      dataset,
      draft: draft({ negatives: [{ item: 'Steel rod', shortfall: 4 }] }),
      today: TODAY,
      features: dataset.features,
      config: { ...dataset.config, blockNegativeStock: false },
    }).find((row) => row.id === 'negative_stock');
    expect(warned?.blocks).toBe(false);
    const credit = evaluateGates({
      dataset,
      draft: draft({ creditLimit: 50000, creditUsed: 71000 }),
      today: TODAY,
      features: dataset.features,
      config: dataset.config,
    }).find((row) => row.id === 'credit_limit');
    expect(credit?.severity).toBe('warn');
    expect(credit?.blocks).toBe(false);
  });

  it('warns when the GSTIN state disagrees with the place of supply', () => {
    const finding = evaluateGates({
      dataset: base,
      draft: draft({ partyGstin: '09AABCA1234F1Z5', placeOfSupply: '27' }),
      today: TODAY,
      features: base.features,
      config: base.config,
    }).find((row) => row.id === 'place_of_supply');
    expect(finding?.severity).toBe('warn');
    expect(finding?.detail).toContain('09');
  });

  it('blocks RCM with no liability ledger and TDS with no section', () => {
    const dataset = datasetWith();
    expect(
      evaluateGates({ dataset, draft: draft({ rcm: true }), today: TODAY, features: dataset.features, config: dataset.config }).find(
        (row) => row.id === 'rcm_ledger',
      )?.blocks,
    ).toBe(true);
    const withRcm = datasetWith({ accounts: [...dataset.accounts, { id: 'l-rcm', name: 'RCM GST payable', group: 'Duties and Taxes' } as unknown as LedgerAccount] });
    expect(
      evaluateGates({ dataset: withRcm, draft: draft({ rcm: true }), today: TODAY, features: dataset.features, config: dataset.config }).find(
        (row) => row.id === 'rcm_ledger',
      ),
    ).toBeUndefined();
    expect(
      evaluateGates({ dataset, draft: draft({ tdsExpected: true }), today: TODAY, features: dataset.features, config: dataset.config }).find(
        (row) => row.id === 'tds_section',
      )?.blocks,
    ).toBe(true);
    expect(
      evaluateGates({
        dataset,
        draft: draft({ tdsExpected: true, tdsSection: '194C' }),
        today: TODAY,
        features: dataset.features,
        config: dataset.config,
      }).find((row) => row.id === 'tds_section'),
    ).toBeUndefined();
  });

  it('refuses to save inside a locked period and says who locked it', () => {
    const dataset = datasetWith({
      periodLock: { mode: 'periodic', tillDate: '2026-11-25' },
      audit: [
        {
          id: 'au-1',
          at: '2026-11-24T09:00:00.000Z',
          actor: 'Meena',
          action: 'Period lock changed',
          entity: 'periodic lock',
          detail: 'Locked up to 2026-11-25',
        } as unknown as AuditEntry,
      ],
    });
    const finding = evaluateGates({ dataset, draft: draft(), today: TODAY, features: dataset.features, config: dataset.config }).find(
      (row) => row.id === 'period_locked',
    );
    expect(finding?.blocks).toBe(true);
    expect(finding?.detail).toContain('Meena');
  });

  it('flags an alter of an approved voucher as needing re-approval', () => {
    const finding = evaluateGates({
      dataset: base,
      draft: draft(),
      today: TODAY,
      features: base.features,
      config: base.config,
      reApprovalNeeded: true,
    }).find((row) => row.id === 're_approval');
    expect(finding?.severity).toBe('warn');
    expect(finding?.fixLabel).toContain('re-approval');
  });

  it('transcribes exactly the §18.6 matrix — nothing else may interrupt a save', () => {
    expect(WARNING_MATRIX).toHaveLength(13);
    expect(WARNING_MATRIX.map((row) => row.condition)).toContain('Period locked');
    expect(WARNING_MATRIX.map((row) => row.condition)).toContain('Duplicate voucher number in series');
    expect(WARNING_MATRIX.every((row) => row.fix.length > 3)).toBe(true);
    expect(WARNING_MATRIX.filter((row) => row.blocks === 'yes').map((row) => row.condition)).toEqual([
      'Voucher does not balance',
      'Tax total ≠ sum of tax lines',
      'Duplicate voucher number in series',
      'Back-dated entry after a filed return period',
      'Missing HSN for an e-invoice-applicable firm',
      'RCM applicable but no liability ledger',
      'TDS section missing on a chargeable payment',
      'Period locked',
    ]);
  });
});

describe('delete, void and their reasons (SPEC-123 / UI-352)', () => {
  it('allows a plain saved voucher to be deleted but insists on a searchable reason', () => {
    const dataset = datasetWith();
    const v = voucher({ id: 'v1' });
    expect(canDelete(dataset, v, TODAY).ok).toBe(true);
    expect(deleteReasonProblem('')).toContain('mandatory');
    expect(deleteReasonProblem('  ')).toContain('mandatory');
    expect(deleteReasonProblem('oops')).toContain('searchable');
    expect(deleteReasonProblem('Entered twice — same bill as SAL-4')).toBeNull();
  });

  it('refuses to delete a voucher whose number has been issued, and offers void instead (TC-064)', () => {
    const withIrn = voucher({ id: 'v2', irn: '2f9a1c0e5b7d8a4f6e3c1b0a9d8e7f6c5d4e3f21a0b9c8d7e6f5a4b3c2d1e0f9' });
    const blocked = canDelete(datasetWith(), withIrn, TODAY);
    expect(blocked.ok).toBe(false);
    expect(blocked.voidInstead).toBe(true);
    expect(blocked.reasons.join(' ')).toContain('IRN');

    const withEwb = voucher({ id: 'v3', ewayBill: { number: '023456789012', validTill: '2026-11-30' } as never });
    expect(canDelete(datasetWith(), withEwb, TODAY).reasons.join(' ')).toContain('E-way bill');

    const withBills = voucher({ id: 'v4', allocations: [{ billType: 'invoice', refNumber: 'INV-9', refDate: '2026-11-01', amount: 500 }] });
    expect(canDelete(datasetWith(), withBills, TODAY).reasons.join(' ')).toContain('allocation');

    const approved = voucher({ id: 'v5', approval: { requestedAt: '', requestedBy: 'a', decision: 'approved' } });
    expect(canDelete(datasetWith(), approved, TODAY).reasons.join(' ')).toContain('Approved');

    const queued = voucher({ id: 'v6', status: 'approval' });
    expect(canDelete(datasetWith(), queued, TODAY).reasons.join(' ')).toContain('approval queue');

    const lockedDown = datasetWith({ periodLock: { mode: 'permanent' } });
    expect(canDelete(lockedDown, voucher({ id: 'v7' }), TODAY).reasons.join(' ')).toContain('locked');
  });
});

describe('concurrent edit and the alteration trail (SPEC-124 / UI-354)', () => {
  it('names the other clerk instead of overwriting silently (TC-066)', () => {
    const v = voucher({
      id: 'v1',
      history: [{ at: '2026-11-26T09:50:00.000Z', by: 'Ravi', action: 'altered', detail: 'Sales SAL-11 altered · 11800.00' }],
    });
    const clash = editConflict(v, 'Meena', '2026-11-26T10:00:00.000Z');
    expect(clash.conflict).toBe(true);
    expect(clash.message).toContain('Ravi');
    expect(clash.message).toContain('10 minutes ago');
    expect(clash.message).toContain('diff');
    expect(editConflict(v, 'Ravi', '2026-11-26T10:00:00.000Z').conflict).toBe(false);
    expect(editConflict(v, 'Meena', '2026-11-26T12:00:00.000Z').conflict).toBe(false);
    expect(editConflict(voucher({ id: 'v2' }), 'Meena', '2026-11-26T10:00:00.000Z').conflict).toBe(false);
  });

  it('counts every alter and shows the field-level diff (TC-067, P-206)', () => {
    const v = voucher({
      id: 'v1',
      history: [
        { at: '2026-11-10T09:00:00.000Z', by: 'Meena', action: 'created', detail: 'created' },
        { at: '2026-11-11T09:00:00.000Z', by: 'Meena', action: 'altered', detail: 'rate fix' },
        { at: '2026-11-12T09:00:00.000Z', by: 'Ravi', action: 'altered', detail: 'tax fix' },
      ],
    });
    expect(alterationCount(v)).toBe(2);
    const diff = alterDiff(v, voucher({ id: 'v1', total: 1250, partyName: 'Alpha & Co', narration: 'corrected' }));
    expect(diff.map((row) => row.field)).toEqual(['party', 'total', 'narration']);
    expect(diff.find((row) => row.field === 'total')).toEqual({ field: 'total', from: '1180', to: '1250' });
  });
});

describe('narration, modes, copies and undo', () => {
  it('ranks the narration library by reuse (UI-334 / P-069)', () => {
    const dataset = datasetWith({
      vouchers: [
        voucher({ id: 'v1', narration: 'Being payment against invoice SAL-4', date: '2026-11-01' }),
        voucher({ id: 'v2', narration: 'Being payment against invoice SAL-4', date: '2026-11-05' }),
        voucher({ id: 'v3', narration: 'Freight reimbursement', date: '2026-10-01' }),
        voucher({ id: 'v4', narration: '  ' }),
      ],
    });
    const library = narrationLibrary(dataset);
    expect(library[0].narration).toBe('Being payment against invoice SAL-4');
    expect(library[0].used).toBe(2);
    expect(library.map((row) => row.narration)).not.toContain('');
  });

  it('keeps the three entry modes and what each row means (§18.2)', () => {
    expect(ENTRY_MODES.map((mode) => mode.id)).toEqual(['details', 'item_invoice', 'inventory_only']);
    expect(ENTRY_MODES.find((mode) => mode.id === 'item_invoice')?.effect).toContain('dual');
    expect(ENTRY_MODES.find((mode) => mode.id === 'inventory_only')?.effect).toContain('no postings');
    expect(ENTRY_MODES.every((mode) => mode.keys.length > 0)).toBe(true);
  });

  it('copies a voucher under a new number and clears its compliance identity (UI-357)', () => {
    const source = voucher({
      id: 'v1',
      number: '11',
      irn: 'abc',
      status: 'posted',
      narration: 'Regular monthly supply',
      allocations: [{ billType: 'invoice', refNumber: 'INV-9', refDate: '2026-11-01', amount: 500 }],
    });
    const copy = copyOfVoucher(source, { id: 'v2', number: '12', date: '2026-11-26', by: 'Meena' });
    expect(copy.number).toBe('12');
    expect(copy.status).toBe('draft');
    expect(copy.irn).toBeUndefined();
    expect(copy.allocations).toEqual([]);
    expect(copy.narration).toContain('Copy of #11');
    expect(copy.history?.[0].action).toBe('created');
  });

  it('undoes and redoes within the session only (UI-355 / P-207)', () => {
    const stack = new UndoStack<string>();
    stack.push('a');
    stack.push('b');
    expect(stack.depth).toBe(2);
    expect(stack.undo('c')).toBe('b');
    expect(stack.undo('b')).toBe('a');
    expect(stack.undo('a')).toBeNull();
    expect(stack.redo('a')).toBe('b');
    expect(stack.canRedo).toBe(true);
    stack.push('z');
    expect(stack.canRedo).toBe(false);
    stack.clear();
    expect(stack.canUndo).toBe(false);
  });

  it('caps the undo depth so a long session cannot grow unbounded', () => {
    const stack = new UndoStack<number>();
    for (let i = 0; i < 60; i += 1) stack.push(i);
    expect(stack.depth).toBe(40);
  });
});

describe('the approval queue (P-078 / UI-344)', () => {
  it('lists submitted vouchers oldest first and ignores tombstones', () => {
    const dataset = datasetWith({
      vouchers: [
        voucher({ id: 'v1', number: '3', date: '2026-11-20', status: 'approval' }),
        voucher({ id: 'v2', number: '1', date: '2026-11-18', status: 'approval' }),
        voucher({ id: 'v3', number: '2', date: '2026-11-19', status: 'posted' }),
        voucher({ id: 'v4', number: '4', date: '2026-11-21', status: 'approval', deleted: true }),
      ],
    });
    expect(approvalQueue(dataset).map((row) => row.id)).toEqual(['v2', 'v1']);
  });

  it('survives a rejected voucher going back to draft with the decision recorded (TC-062)', () => {
    const dataset = datasetWith({
      vouchers: [voucher({ id: 'v1', status: 'draft', approval: { requestedAt: '', requestedBy: 'Meena', decidedAt: '', decidedBy: 'Ravi', decision: 'rejected', comment: 'Amount wrong' } })],
    });
    expect(deriveState(dataset, dataset.vouchers[0], TODAY)).toBe('draft');
    expect(dataset.vouchers[0].approval?.decision).toBe('rejected');
    expect(allowedOperations('draft').submit).toBe(true);
  });
});

describe('auto-reversal and post-dating (P-062, P-063)', () => {
  it('mirrors an entry as a zero-GST journal that names the voucher it unwinds', () => {
    const original = voucher({
      id: 'v-rev',
      type: 'receipt',
      number: 'RCP/7',
      date: '2026-11-05',
      partyName: 'Mehta Garments',
      lines: [
        { ledgerName: 'Bank', taxable: 24000, gstRate: 0 },
        { ledgerName: 'Mehta Garments', taxable: 24000, gstRate: 0 },
      ],
      subtotal: 24000,
      cgst: 1200,
      sgst: 1200,
      igst: 0,
      total: 24000,
      reversesOn: '2026-11-25',
    });
    const mirror = mirrorVoucher(original, {
      id: 'v-mirror',
      number: 'JV/3',
      date: '2026-11-25',
      at: '2026-11-25T09:00:00.000Z',
      by: 'Owner',
    });
    expect(mirror.type).toBe('journal');
    expect(mirror.lines.map((line) => line.ledgerName)).toEqual(['Mehta Garments', 'Bank']);
    expect(mirror.cgst + mirror.sgst + mirror.igst).toBe(0);
    expect(mirror.total).toBe(24000);
    expect(mirror.status).toBe('posted');
    expect(mirror.reversesVoucherId).toBe('v-rev');
    expect(mirror.narration).toContain('Reversal of RCP/7');
    // §17.3 — a reversal is added to the books, never applied over the original entry.
    expect(original.reversedBy).toBeUndefined();
  });

  it('lists the entries waiting to unwind, soonest first, and retires the ones already raised', () => {
    const ds = datasetWith({
      vouchers: [
        voucher({ id: 'v-a', number: 'A', reversesOn: '2026-12-10' }),
        voucher({ id: 'v-b', number: 'B', reversesOn: '2026-11-20' }),
        voucher({ id: 'v-c', number: 'C', reversesOn: '2026-11-30', reversedBy: 'v-m' }),
        voucher({ id: 'v-d', number: 'D', deleted: true, reversesOn: '2026-11-19' }),
        voucher({ id: 'v-e', number: 'E' }),
      ],
    });
    const rows = reversalSchedule(ds, TODAY);
    expect(rows.map((row) => row.voucher.id)).toEqual(['v-b', 'v-a']);
    expect(rows[0].due).toBe(true);
    expect(rows[0].daysAway).toBe(-6);
    expect(rows[1].due).toBe(false);
    expect(rows[1].daysAway).toBe(14);
    expect(rows.every((row) => !row.raised)).toBe(true);
  });

  it('flags a posted entry whose effective date has not arrived yet (P-063)', () => {
    expect(
      isPostDatedVoucher(voucher({ id: 'x', date: '2026-11-01', effectiveDate: '2026-12-01' }), TODAY),
    ).toBe(true);
    expect(
      isPostDatedVoucher(voucher({ id: 'x', date: '2026-11-01', effectiveDate: '2026-11-26' }), TODAY),
    ).toBe(false);
    expect(isPostDatedVoucher(voucher({ id: 'x', date: '2026-12-20' }), TODAY)).toBe(true);
    // An unposted entry is not in the books yet, so it is not "post-dated".
    expect(isPostDatedVoucher(voucher({ id: 'x', date: '2026-12-20', status: 'draft' }), TODAY)).toBe(false);
  });
});
