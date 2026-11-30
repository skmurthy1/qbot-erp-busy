import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { buildPayrollVoucher, buildSalaryRun, prevMonth } from '@/lib/payroll';
import type { PersistedState } from '@/types/state';
import type { AttendanceRecord, ErpDataset } from '@/types/erp';

const TODAY = '2026-11-25';
/** The seed books last month, so a fresh run in a test has to use the current one. */
const RUN_MONTH = TODAY.slice(0, 7);
const SEED_MONTH = prevMonth(RUN_MONTH);

/**
 * P-056 / P-057 through `reducer()`: the register is the firm's attendance record and the
 * Pay Voucher is the money, and neither is allowed to depend on a screen behaving itself.
 */
function seeded(): { state: PersistedState; clientId: string; dataset: ErpDataset } {
  const state = createSeedState(TODAY);
  const clientId = state.clients[0].id;
  return { state, clientId, dataset: state.erpData[clientId] };
}

function row(patch: Partial<AttendanceRecord> = {}): AttendanceRecord {
  return {
    id: 'att-test-1',
    clientId: 'cl-1',
    employeeId: 'cl-1-emp-1',
    month: SEED_MONTH,
    workingDays: 26,
    presentDays: 24,
    lopDays: 2,
    ...patch,
  };
}

describe('attendance register in the reducer (P-057)', () => {
  it('keeps one row per employee and month, the later answer winning', () => {
    const { state, clientId } = seeded();
    const first = reducer(state, {
      type: 'payroll/attendance-set',
      clientId,
      record: row({ employeeId: `${clientId}-emp-1`, lopDays: 2 }),
    });
    const second = reducer(first, {
      type: 'payroll/attendance-set',
      clientId,
      record: row({ id: 'att-test-2', employeeId: `${clientId}-emp-1`, lopDays: 5, presentDays: 21 }),
    });
    const rows = second.erpData[clientId].attendance.filter(
      (entry) => entry.employeeId === `${clientId}-emp-1` && entry.month === SEED_MONTH,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].lopDays).toBe(5);
    expect(rows[0].presentDays).toBe(21);
    expect(rows[0].updatedAt).toBeTruthy();
    expect(second.erpData[clientId].audit[0]?.action).toBe('Attendance recorded');
    expect(second.erpData[clientId].audit[0]?.detail).toContain('5 LOP');
  });

  it('refuses a row for an employee the firm does not have', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'payroll/attendance-set',
      clientId,
      record: row({ employeeId: 'no-such-employee' }),
    });
    expect(next.erpData[clientId].attendance).toBe(state.erpData[clientId].attendance);
  });

  it('drops a row when the month is corrected back to full pay', () => {
    const { state, clientId } = seeded();
    const target = state.erpData[clientId].attendance.find((entry) => entry.month === SEED_MONTH);
    expect(target).toBeTruthy();
    const next = reducer(state, { type: 'payroll/attendance-delete', clientId, recordId: target!.id });
    expect(next.erpData[clientId].attendance.some((entry) => entry.id === target!.id)).toBe(false);
    expect(next.erpData[clientId].audit[0]?.action).toBe('Attendance removed');
  });
});

describe('salary run and its Pay Voucher (P-056)', () => {
  it('books the run and the voucher together, then regenerates the ledger behind them', () => {
    const { state, clientId, dataset } = seeded();
    const employees = dataset.employees.filter((employee) => employee.active);
    const run = buildSalaryRun('run-test-1', clientId, RUN_MONTH, employees, `${TODAY}T10:00:00.000Z`);
    const voucher = buildPayrollVoucher(run, {
      id: 'vch-test-payroll',
      number: 'PRL/TEST/0001',
      date: TODAY,
    });
    const next = reducer(state, { type: 'payroll/run-create', clientId, run, voucher, actor: 'Meena' });
    const after = next.erpData[clientId];

    expect(after.salaryRuns[0].id).toBe('run-test-1');
    expect(after.vouchers.some((entry) => entry.id === voucher.id)).toBe(true);

    const entries = after.ledgers.filter((entry) => entry.voucherId === voucher.id);
    const debit = entries.reduce((sum, entry) => sum + entry.debit, 0);
    const credit = entries.reduce((sum, entry) => sum + entry.credit, 0);
    expect(entries.length).toBeGreaterThan(1);
    expect(debit).toBeCloseTo(credit, 2);
    expect(debit).toBeCloseTo(run.totalGross, 2);
    expect(entries.some((entry) => entry.ledgerName === 'Salaries' && entry.debit > 0)).toBe(true);

    const audit = after.audit[0];
    expect(audit?.action).toBe('Salary run processed');
    expect(audit?.detail).toContain('PRL/TEST/0001');
    expect(audit?.actor).toBe('Meena');
  });

  it('adds the ledger masters a payroll head still needs', () => {
    const { state, clientId, dataset } = seeded();
    const employees = dataset.employees.filter((employee) => employee.active);
    const run = buildSalaryRun('run-test-2', clientId, RUN_MONTH, employees, `${TODAY}T10:00:00.000Z`);
    const voucher = buildPayrollVoucher(run, {
      id: 'vch-test-payroll-2',
      number: 'PRL/TEST/0002',
      date: TODAY,
      pfHead: 'Provident Fund Payable',
      tdsHead: 'TDS payable',
    });
    const next = reducer(state, { type: 'payroll/run-create', clientId, run, voucher });
    const names = next.erpData[clientId].accounts.map((account) => account.name);
    expect(names).toContain('Provident Fund Payable');
    expect(names).toContain('TDS payable');
  });

  it('refuses a second run for a month already processed', () => {
    const { state, clientId, dataset } = seeded();
    const employees = dataset.employees.filter((employee) => employee.active);
    const run = buildSalaryRun('run-test-3', clientId, SEED_MONTH, employees, `${TODAY}T10:00:00.000Z`);
    const next = reducer(state, { type: 'payroll/run-create', clientId, run });
    expect(next.erpData[clientId].salaryRuns).toBe(dataset.salaryRuns);
  });

  it('still books a bare run when no voucher is carried, so old callers keep working', () => {
    const { state, clientId, dataset } = seeded();
    const employees = dataset.employees.filter((employee) => employee.active);
    const run = buildSalaryRun('run-test-4', clientId, RUN_MONTH, employees, `${TODAY}T10:00:00.000Z`);
    const before = dataset.vouchers.length;
    const next = reducer(state, { type: 'payroll/run-create', clientId, run });
    expect(next.erpData[clientId].vouchers).toHaveLength(before);
    expect(next.erpData[clientId].audit[0]?.detail).not.toContain('posted');
  });
});
