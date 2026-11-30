import { describe, expect, it } from 'vitest';
import type { ErpOrder, PurchaseRequisition, RequisitionLine, StockItem } from '@/types/erp';
import {
  REQUISITION_STATUSES,
  canMoveRequisition,
  nextRequisitionNumber,
  requisitionAge,
  requisitionDecisionProblem,
  requisitionErrors,
  requisitionFunnel,
  requisitionMoves,
  requisitionOverdue,
  requisitionQty,
  requisitionStatusLabel,
  requisitionToOrder,
  requisitionValue,
} from './requisitions';

/**
 * P-054 — the indent. The rules worth testing are the ones a firm relies on to keep purchasing
 * honest: an estimate never becomes a commitment by itself, and the person who asks is not the
 * person who says yes.
 */

const TODAY = '2026-11-30';

const items: StockItem[] = [
  {
    id: 'stk-shirts',
    name: 'Cotton shirts',
    sku: 'CS-001',
    hsn: '6205',
    unit: 'pcs',
    gstRate: 5,
    openingQty: 0,
    openingRate: 0,
    reorderLevel: 0,
    godown: 'Main godown',
  },
  {
    id: 'stk-cartons',
    name: 'Packaging cartons',
    sku: 'PC-004',
    hsn: '4819',
    unit: 'Nos',
    gstRate: 18,
    openingQty: 0,
    openingRate: 0,
    reorderLevel: 0,
    godown: 'Main godown',
  },
];

function row(patch: Partial<PurchaseRequisition> = {}): PurchaseRequisition {
  const lines: RequisitionLine[] = [
    { description: 'Cotton shirts', stockItemId: 'stk-shirts', quantity: 60, unit: 'pcs', estRate: 430 },
  ];
  return {
    id: 'req-1',
    clientId: 'cl-1',
    number: 'REQ/2026-27/0001',
    date: '2026-11-20',
    raisedBy: 'Ravi Kumar',
    reason: 'Wholesale commitment to Saanvi Stationers.',
    lines,
    estimatedValue: requisitionValue(lines),
    status: 'pending',
    approval: { requestedAt: '2026-11-20T10:05:00.000Z', requestedBy: 'Ravi Kumar' },
    createdAt: '2026-11-20T10:05:00.000Z',
    ...patch,
  };
}

describe('numbers and values (P-054)', () => {
  it('opens the series on the financial year, like every other document', () => {
    expect(nextRequisitionNumber([], TODAY)).toBe('REQ/2026-27/0001');
    expect(nextRequisitionNumber([{ number: 'REQ/2026-27/0003' }], TODAY)).toBe('REQ/2026-27/0004');
    // A draft was deleted, leaving a gap: the series must not reuse the number still on file.
    expect(
      nextRequisitionNumber([{ number: 'REQ/2026-27/0006' }, { number: 'REQ/2026-27/0004' }], TODAY),
    ).toBe('REQ/2026-27/0007');
    expect(nextRequisitionNumber([{ number: 'REQ/2025-26/0031' }], '2026-03-10')).toBe('REQ/2025-26/0032');
  });

  it('values the request at the estimate, not at any booked rate', () => {
    const lines: RequisitionLine[] = [
      { description: 'Cotton shirts', quantity: 3, estRate: 430.333 },
      { description: 'Cartons', quantity: 12, estRate: 27.5 },
      { description: 'Unknown yet', quantity: 4 },
    ];
    expect(requisitionValue(lines)).toBe(1621);
    expect(requisitionQty(lines)).toBe(19);
    expect(requisitionValue([])).toBe(0);
  });

  it('labels every state in words a store-keeper uses', () => {
    expect(REQUISITION_STATUSES.map((state) => state.id)).toEqual([
      'draft',
      'pending',
      'approved',
      'rejected',
      'ordered',
      'cancelled',
    ]);
    expect(requisitionStatusLabel('pending')).toBe('Pending approval');
    expect(REQUISITION_STATUSES.every((state) => state.means.length > 10)).toBe(true);
  });
});

describe('requisitionErrors (P-054)', () => {
  it('refuses an indent with nothing on it', () => {
    const errors = requisitionErrors({ raisedBy: 'Ravi Kumar', lines: [] });
    expect(errors).toContain('Name at least one item — an indent with nothing on it is not a request.');
  });

  it('catches a blank quantity, a negative estimate and an item that is not in the stock list', () => {
    const errors = requisitionErrors(
      {
        raisedBy: 'Ravi Kumar',
        lines: [
          { description: 'Cotton shirts', stockItemId: 'stk-nope', quantity: 0, estRate: -5 },
          { description: '', quantity: 4 },
        ],
      },
      { knownItems: items },
    );
    expect(errors.join(' ')).toContain('needs a quantity above zero');
    expect(errors.join(' ')).toContain('negative estimate');
    expect(errors.join(' ')).toContain('not in the stock list');
    expect(errors).toHaveLength(3);
  });

  it('requires a raiser always, and a reason only to submit', () => {
    const noRaiser = requisitionErrors({ lines: [{ description: 'Chairs', quantity: 2 }], raisedBy: '  ' });
    expect(noRaiser).toContain('Say who is asking — approval is meaningless without a raiser to separate it from.');
    const draft = requisitionErrors(row({ reason: '' }));
    expect(draft).toEqual([]);
    expect(requisitionErrors(row({ reason: '' }), { requireReason: true })).toContain(
      'Give the reason an approver would act on — a job, a machine, a customer order.',
    );
  });

  it('rejects a needed-by date that falls before the day the indent was raised', () => {
    expect(requisitionErrors(row({ requiredBy: '2026-11-10' }))).toContain(
      'The needed-by date falls before the day the indent was raised.',
    );
  });

  it('accepts a clean indent', () => {
    expect(requisitionErrors(row({ requiredBy: '2026-12-10' }), { requireReason: true, knownItems: items })).toEqual([]);
  });
});

describe('the transition table (P-054)', () => {
  it('lets a request walk forward one step at a time', () => {
    expect(canMoveRequisition('draft', 'pending')).toBe(true);
    expect(canMoveRequisition('pending', 'approved')).toBe(true);
    expect(canMoveRequisition('pending', 'rejected')).toBe(true);
    expect(canMoveRequisition('approved', 'ordered')).toBe(true);
    expect(canMoveRequisition('approved', 'cancelled')).toBe(true);
  });

  it('forbids the shortcuts that would make the trail lie', () => {
    expect(canMoveRequisition('draft', 'approved')).toBe(false);
    expect(canMoveRequisition('draft', 'ordered')).toBe(false);
    expect(canMoveRequisition('pending', 'ordered')).toBe(false);
    expect(canMoveRequisition('pending', 'draft')).toBe(false);
  });

  it('treats a refusal, an order and a cancellation as finished', () => {
    expect(requisitionMoves('rejected')).toEqual([]);
    expect(requisitionMoves('ordered')).toEqual([]);
    expect(requisitionMoves('cancelled')).toEqual([]);
    // A second yes on the same number is a new request, not a reopening.
    expect(canMoveRequisition('rejected', 'approved')).toBe(false);
  });
});

describe('requisitionDecisionProblem (P-054)', () => {
  it('will not let the raiser approve their own indent (§17.3)', () => {
    expect(requisitionDecisionProblem(row(), 'approved', 'ravi kumar')).toContain(
      'cannot approve it',
    );
    expect(requisitionDecisionProblem(row(), 'approved', 'Owner')).toBeNull();
  });

  it('only decides something that is actually waiting', () => {
    expect(requisitionDecisionProblem(row({ status: 'draft' }), 'approved', 'Owner')).toContain(
      'has to be pending approval first',
    );
    expect(requisitionDecisionProblem(row({ status: 'ordered' }), 'rejected', 'Owner')).toContain(
      'has to be pending approval first',
    );
  });

  it('refuses to approve a request nobody explained', () => {
    expect(requisitionDecisionProblem(row({ reason: '' }), 'approved', 'Owner')).toContain(
      'approve it only after the raiser states what it is for',
    );
    // A rejection needs no reason to be allowed — the comment box carries it.
    expect(requisitionDecisionProblem(row({ reason: '' }), 'rejected', 'Owner')).toBeNull();
  });

  it('lets somebody else reject it', () => {
    expect(requisitionDecisionProblem(row(), 'rejected', 'Owner')).toBeNull();
  });
});

describe('age, overdue and the funnel (P-054)', () => {
  it('counts the wait from the day it was raised', () => {
    expect(requisitionAge(row({ date: '2026-11-20' }), TODAY)).toBe(10);
    expect(requisitionAge(row({ date: '2026-12-05' }), TODAY)).toBe(0);
  });

  it('calls a request overdue only while it can still be bought', () => {
    expect(requisitionOverdue(row({ requiredBy: '2026-11-25' }), TODAY)).toBe(true);
    expect(requisitionOverdue(row({ requiredBy: '2026-12-25' }), TODAY)).toBe(false);
    expect(requisitionOverdue(row({ requiredBy: '2026-11-25', status: 'rejected' }), TODAY)).toBe(false);
    expect(requisitionOverdue(row({ requiredBy: '2026-11-25', status: 'ordered' }), TODAY)).toBe(false);
    expect(requisitionOverdue(row(), TODAY)).toBe(false);
  });

  it('answers what is stuck in purchasing in one look', () => {
    const rows = [
      row({ id: 'r1', status: 'pending', date: '2026-11-10', requiredBy: '2026-11-20', estimatedValue: 25800 }),
      row({ id: 'r2', status: 'pending', date: '2026-11-28', estimatedValue: 9400 }),
      row({ id: 'r3', status: 'approved', estimatedValue: 5120 }),
      row({ id: 'r4', status: 'rejected' }),
      row({ id: 'r5', status: 'draft' }),
      row({ id: 'r6', status: 'ordered', estimatedValue: 25800 }),
    ];
    const funnel = requisitionFunnel(rows, TODAY);
    expect(funnel.total).toBe(6);
    expect(funnel.counts.pending).toBe(2);
    expect(funnel.pendingValue).toBe(35200);
    expect(funnel.approvedValue).toBe(5120);
    expect(funnel.overdue).toBe(1);
    expect(funnel.stale).toBe(1);
    expect(funnel.oldestDays).toBe(20);
    expect(requisitionFunnel([], TODAY).total).toBe(0);
  });
});

describe('requisitionToOrder (P-054)', () => {
  it('carries the item, the estimate and the indent number across to the order', () => {
    const source = row({
      supplierSuggestion: 'Kiran Textiles',
      lines: [
        { description: 'Cotton shirts', stockItemId: 'stk-shirts', quantity: 60, unit: 'pcs', estRate: 430 },
        { description: 'Denim jeans', quantity: 24, unit: 'pcs', estRate: 660 },
      ],
    });
    const order: ErpOrder = requisitionToOrder(source, items, '2026-11-22', 'PO/2026-27/0007');
    expect(order.kind).toBe('purchase_order');
    expect(order.number).toBe('PO/2026-27/0007');
    expect(order.partyName).toBe('Kiran Textiles');
    expect(order.status).toBe('open');
    expect(order.notes).toContain('Against requisition REQ/2026-27/0001');
    expect(order.total).toBe(41640);

    const linked = order.lines[0];
    expect(linked.stockItemId).toBe('stk-shirts');
    expect(linked.hsn).toBe('6205');
    expect(linked.gstRate).toBe(5);
    expect(linked.taxable).toBe(25800);
    expect(linked.narration).toBeUndefined();

    // A line with no stock item behind it is still a real order line: the description becomes the
    // ledger the buyer will replace, and stays readable on the print.
    const loose = order.lines[1];
    expect(loose.ledgerName).toBe('Denim jeans');
    expect(loose.narration).toBe('Denim jeans');
    expect(loose.gstRate).toBe(18);
  });

  it('names a supplier when the raiser could not', () => {
    const order = requisitionToOrder(row({ supplierSuggestion: '   ' }), items, TODAY, 'PO/2026-27/0008');
    expect(order.partyName).toBe('Supplier to be nominated');
  });
});
