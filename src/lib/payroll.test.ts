import { describe, expect, it } from 'vitest';
import type { AttendanceRecord, Employee, ErpDataset } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { emptyDataset } from './dataset';
import { voucherToLedgerEntries } from './gst';
import {
  buildPayrollVoucher,
  buildSalaryRun,
  missingRegister,
  monthLabel,
  monthlyPayrollCost,
  payrollPostingGate,
  payrollTotals,
  payrollVoucherDate,
  prevMonth,
  salaryLine,
  standardWorkingDays,
} from './payroll';

function employee(patch: Partial<Employee>): Employee {
  return {
    id: 'emp-1',
    clientId: 'cl-1',
    name: 'Mohan Sharma',
    designation: 'Sales executive',
    joinDate: '2024-06-10',
    monthlySalary: 32000,
    tdsPercent: 5,
    active: true,
    ...patch,
  };
}

describe('salaryLine', () => {
  it('deducts PF on half of gross as basic and TDS on gross', () => {
    const line = salaryLine(employee({}));
    expect(line.gross).toBe(32000);
    expect(line.pf).toBe(1920);
    expect(line.tds).toBe(1600);
    expect(line.net).toBe(28480);
  });

  it('handles zero TDS', () => {
    const line = salaryLine(employee({ tdsPercent: 0 }));
    expect(line.tds).toBe(0);
    expect(line.net).toBe(30080);
  });
});

describe('payrollTotals', () => {
  it('sums components across lines', () => {
    const totals = payrollTotals([
      salaryLine(employee({ monthlySalary: 32000, tdsPercent: 5 })),
      salaryLine(employee({ id: 'emp-2', name: 'Arjun', monthlySalary: 18500, tdsPercent: 0 })),
    ]);
    expect(totals.gross).toBe(50500);
    expect(totals.pf).toBe(3030);
    expect(totals.tds).toBe(1600);
    expect(totals.net).toBe(45870);
  });
});

describe('buildSalaryRun', () => {
  it('skips inactive employees and carries month metadata', () => {
    const run = buildSalaryRun(
      'run-1',
      'cl-1',
      '2026-10',
      [
        employee({}),
        employee({ id: 'emp-2', name: 'Gone', active: false }),
        employee({ id: 'emp-3', name: 'Arjun', monthlySalary: 18500, tdsPercent: 0 }),
      ],
      '2026-11-05T10:00:00.000Z',
    );
    expect(run.lines.map((line) => line.name)).toEqual(['Mohan Sharma', 'Arjun']);
    expect(run.month).toBe('2026-10');
    expect(run.totalGross).toBe(50500);
    expect(run.totalNet).toBe(45870);
  });
});

describe('helpers', () => {
  it('labels months and walks back a month', () => {
    expect(monthLabel('2026-10')).toBe('October 2026');
    expect(prevMonth('2026-11')).toBe('2026-10');
    expect(prevMonth('2027-01')).toBe('2026-12');
  });

  it('sums the payroll cost of active employees', () => {
    const dataset = {
      employees: [employee({}), employee({ id: 'e2', monthlySalary: 18500, active: false })],
    } as never;
    expect(monthlyPayrollCost(dataset)).toBe(32000);
  });
});

/* --------------------------------------------------------------- P-057 attendance */

function record(patch: Partial<AttendanceRecord> = {}): AttendanceRecord {
  return {
    id: 'att-1',
    clientId: 'cl-1',
    employeeId: 'emp-1',
    month: '2026-10',
    workingDays: 26,
    presentDays: 22,
    lopDays: 4,
    ...patch,
  };
}

describe('salaryLine with an attendance register (P-057)', () => {
  it('pays the full month when no register row exists', () => {
    const line = salaryLine(employee({}));
    expect(line.gross).toBe(32000);
    expect(line.payableDays).toBeUndefined();
    expect(line.workingDays).toBeUndefined();
  });

  it('pro-rates gross on paid days and re-derives PF and TDS from the reduced gross', () => {
    const line = salaryLine(employee({}), record());
    expect(line.payableDays).toBe(22);
    expect(line.workingDays).toBe(26);
    expect(line.lopDays).toBe(4);
    expect(line.gross).toBe(27076.92);
    expect(line.basic).toBe(13538.46);
    expect(line.pf).toBe(1624.62);
    expect(line.tds).toBe(1353.85);
    expect(line.net).toBe(24098.45);
  });

  it('treats an unusable row as no row at all', () => {
    expect(salaryLine(employee({}), record({ workingDays: 0 })).gross).toBe(32000);
  });

  it('caps LOP at the days the month had, so a typo cannot pay a negative salary', () => {
    const line = salaryLine(employee({}), record({ workingDays: 26, lopDays: 40 }));
    expect(line.payableDays).toBe(0);
    expect(line.gross).toBe(0);
    expect(line.net).toBe(0);
  });
});

describe('buildSalaryRun with attendance (P-057)', () => {
  const employees = [employee({}), employee({ id: 'emp-3', name: 'Arjun', monthlySalary: 18500, tdsPercent: 0 })];

  it('omits the register counters when nobody is on the register', () => {
    const run = buildSalaryRun('run-1', 'cl-1', '2026-10', employees, '2026-11-05T10:00:00.000Z');
    expect(run.attendanceCount).toBeUndefined();
    expect(run.totalPayableDays).toBeUndefined();
    expect(run.totalGross).toBe(50500);
  });

  it('prices only the covered employees and counts the days it paid', () => {
    const run = buildSalaryRun('run-1', 'cl-1', '2026-10', employees, '2026-11-05T10:00:00.000Z', [
      record(),
      record({ id: 'att-2', employeeId: 'emp-3', workingDays: 26, presentDays: 26, lopDays: 0 }),
    ]);
    expect(run.attendanceCount).toBe(2);
    expect(run.totalPayableDays).toBe(48);
    expect(run.lines[0].gross).toBe(27076.92);
    expect(run.lines[1].gross).toBe(18500);
    expect(run.totalGross).toBe(45576.92);
  });

  it('lists who is still missing a row', () => {
    const missing = missingRegister(
      { employees, attendance: [record()] } as never,
      '2026-10',
    );
    expect(missing.map((entry) => entry.employee.name)).toEqual(['Arjun']);
  });
});

describe('working-day helpers (P-057)', () => {
  it('counts a six-day week', () => {
    expect(standardWorkingDays('2026-10')).toBe(27);
    expect(standardWorkingDays('2026-11')).toBe(25);
    expect(standardWorkingDays('2026-02')).toBe(24);
    expect(standardWorkingDays('2024-02')).toBe(25);
    expect(standardWorkingDays('nonsense')).toBe(0);
  });

  it('dates the voucher at month end but never in the future', () => {
    expect(payrollVoucherDate('2026-10', '2026-11-25')).toBe('2026-10-31');
    expect(payrollVoucherDate('2026-11', '2026-11-25')).toBe('2026-11-25');
  });
});

/* ------------------------------------------------------------- P-056 pay voucher */

describe('buildPayrollVoucher (P-056)', () => {
  const run = buildSalaryRun(
    'run-1',
    'cl-1',
    '2026-10',
    [employee({}), employee({ id: 'emp-3', name: 'Arjun', monthlySalary: 18500, tdsPercent: 0 })],
    '2026-11-05T10:00:00.000Z',
  );
  const voucher = buildPayrollVoucher(run, {
    id: 'vch-prl-1',
    number: 'PRL/2026-27/0001',
    date: '2026-10-31',
  });

  it('is a posted payroll document against the month', () => {
    expect(voucher.type).toBe('payroll');
    expect(voucher.status).toBe('posted');
    expect(voucher.total).toBe(50500);
    expect(voucher.partyName).toBe('Payroll · October 2026');
    expect(voucher.lines.map((line) => line.ledgerName)).toEqual([
      'Salaries',
      'Provident Fund Payable',
      'TDS payable',
      'Bank',
    ]);
  });

  it('posts one salary debit against the split credits and balances', () => {
    const entries = voucherToLedgerEntries(voucher);
    const debit = entries.reduce((sum, row) => sum + row.debit, 0);
    const credit = entries.reduce((sum, row) => sum + row.credit, 0);
    expect(debit).toBe(50500);
    expect(credit).toBe(50500);
    expect(entries.find((row) => row.debit > 0)?.ledgerName).toBe('Salaries');
    expect(
      entries.filter((row) => row.credit > 0).map((row) => `${row.ledgerName}:${row.credit}`),
    ).toEqual(['Provident Fund Payable:3030', 'TDS payable:1600', 'Bank:45870']);
  });

  it('pays cash out of the cash head when the run says so', () => {
    const cash = buildPayrollVoucher(run, {
      id: 'vch-prl-2',
      number: 'PRL/2026-27/0002',
      date: '2026-10-31',
      paymentMode: 'cash',
    });
    expect(cash.lines.at(-1)?.ledgerName).toBe('Cash');
    expect(cash.paymentMode).toBe('cash');
  });

  it('carries the attendance story into the narration', () => {
    const attended = buildSalaryRun(
      'run-2',
      'cl-1',
      '2026-10',
      [employee({})],
      '2026-11-05T10:00:00.000Z',
      [record()],
    );
    expect(
      buildPayrollVoucher(attended, { id: 'v', number: 'PRL/1', date: '2026-10-31' }).narration,
    ).toContain('22 paid days');
  });
});

describe('payrollPostingGate — the Pay Voucher clears the same walls as any posting', () => {
  const date = '2026-10-31' as ISODate;
  const datasetWith = (patch: Partial<ErpDataset>): ErpDataset => ({
    ...emptyDataset('2026-11-26'),
    ...patch,
  });

  it('lets a run post in an open, unfiled month', () => {
    expect(payrollPostingGate(datasetWith({}), date)).toBeNull();
  });

  it('refuses a month behind a periodic lock', () => {
    const gate = payrollPostingGate(
      datasetWith({ periodLock: { mode: 'periodic', tillDate: '2026-10-31' } }),
      date,
    );
    expect(gate).toContain('periodic lock up to 2026-10-31');
  });

  it('refuses a month whose GSTR-1 is already filed', () => {
    const gate = payrollPostingGate(
      datasetWith({
        gstFilings: [
          { period: '2026-10', gstr1: { filedAt: '2026-11-10T00:00:00.000Z', ackNumber: 'ACK-1' } },
        ],
      }),
      date,
    );
    expect(gate).toContain('2026-10 was filed');
    expect(gate).toContain('ACK-1');
  });
});
