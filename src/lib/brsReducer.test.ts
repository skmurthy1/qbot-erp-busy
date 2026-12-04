import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import type { BankStatementLine } from '@/types/erp';
import type { PersistedState } from '@/types/state';

const TODAY = '2026-11-26';

function seeded(): { state: PersistedState; clientId: string } {
  const state = createSeedState(TODAY);
  return { state, clientId: state.clients[0].id };
}

function line(patch: Partial<BankStatementLine> = {}): BankStatementLine {
  return {
    id: 'bnk-1',
    date: '2026-11-05',
    narration: 'NEFT Deccan Hardware',
    ref: 'NEFT7712',
    debit: 0,
    credit: 5154,
    ...patch,
  };
}

describe('bank statement import in the reducer', () => {
  it('keeps the reconciliation when the same statement is imported again', () => {
    const { state, clientId } = seeded();
    const first = reducer(state, {
      type: 'brs/import',
      clientId,
      lines: [line(), line({ id: 'bnk-2', date: '2026-11-06', debit: 8400, credit: 0 })],
      fileName: 'statement.csv',
    });
    const matched = reducer(first, {
      type: 'brs/match',
      clientId,
      match: { bookEntryId: 'le-1', bankLineId: 'bnk-1' },
    });

    const again = reducer(matched, {
      type: 'brs/import',
      clientId,
      lines: [line({ id: 'fresh-1' }), line({ id: 'fresh-2', date: '2026-11-06', debit: 8400, credit: 0 })],
      fileName: 'statement.csv',
    });

    expect(again).toBe(matched);
    expect(again.erpData[clientId].brs.matches).toHaveLength(1);
    expect(again.erpData[clientId].brs.lines.map((row) => row.id)).toEqual(['bnk-1', 'bnk-2']);
  });

  it('refuses an empty import instead of wiping the loaded statement', () => {
    const { state, clientId } = seeded();
    const loaded = reducer(state, {
      type: 'brs/import',
      clientId,
      lines: [line()],
      fileName: 'statement.csv',
    });
    const empty = reducer(loaded, {
      type: 'brs/import',
      clientId,
      lines: [],
      fileName: 'empty.csv',
    });
    expect(empty).toBe(loaded);
    expect(empty.erpData[clientId].brs.lines).toHaveLength(1);
  });
});
