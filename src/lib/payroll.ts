import type {
  AttendanceRecord,
  Employee,
  ErpDataset,
  SalaryLine,
  SalaryRun,
  Voucher,
  VoucherLine,
} from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { round2 } from './money';
import { filedPeriodGate, periodLockGate } from './voucherLifecycle';

const BASIC_RATIO = 0.5;
const PF_RATE = 0.12;

/** Heads a Pay Voucher is written against. A firm may rename them; the defaults match the seed chart. */
export const PAYROLL_HEADS = {
  expense: 'Salaries',
  pf: 'Provident Fund Payable',
  tds: 'TDS payable',
} as const;

/**
 * P-057 — the register row for one employee in one month, if the firm keeps one.
 * The key is the pair, because a month is re-entered (a leave approved late) and the
 * later answer is the right one.
 */
export function attendanceRow(
  records: AttendanceRecord[],
  employeeId: string,
  month: string,
): AttendanceRecord | undefined {
  return records.find((row) => row.employeeId === employeeId && row.month === month);
}

/**
 * The day count a month is actually paid on. Returns null when there is no register row
 * or the row is unusable (nobody recorded how many days the month had), which the caller
 * reads as "pay the full monthly gross" — the answer every firm that keeps no attendance
 * expects, and the reason the payroll maths stayed backward-compatible.
 */
export function payableDays(
  attendance?: AttendanceRecord,
): { working: number; payable: number; lop: number } | null {
  if (!attendance) return null;
  const working = Math.max(0, Math.round(Number(attendance.workingDays) || 0));
  if (working <= 0) return null;
  const lop = Math.min(working, Math.max(0, Math.round(Number(attendance.lopDays) || 0)));
  return { working, payable: working - lop, lop };
}

export function salaryLine(employee: Employee, attendance?: AttendanceRecord): SalaryLine {
  const days = payableDays(attendance);
  const gross = days ? round2((employee.monthlySalary * days.payable) / days.working) : employee.monthlySalary;
  const basic = round2(gross * BASIC_RATIO);
  const pf = round2(basic * PF_RATE);
  const tds = round2((gross * employee.tdsPercent) / 100);
  return {
    employeeId: employee.id,
    name: employee.name,
    designation: employee.designation,
    gross,
    pf,
    tds,
    net: round2(gross - pf - tds),
    basic,
    ...(days ? { payableDays: days.payable, workingDays: days.working, lopDays: days.lop } : {}),
  };
}

export function payrollTotals(lines: SalaryLine[]): {
  gross: number;
  pf: number;
  tds: number;
  net: number;
} {
  return {
    gross: round2(lines.reduce((sum, line) => sum + line.gross, 0)),
    pf: round2(lines.reduce((sum, line) => sum + line.pf, 0)),
    tds: round2(lines.reduce((sum, line) => sum + line.tds, 0)),
    net: round2(lines.reduce((sum, line) => sum + line.net, 0)),
  };
}

export function buildSalaryRun(
  id: string,
  clientId: string,
  month: string,
  employees: Employee[],
  processedAt: string,
  attendance: AttendanceRecord[] = [],
): SalaryRun {
  const active = employees.filter((employee) => employee.active);
  const lines = active.map((employee) =>
    salaryLine(employee, attendanceRow(attendance, employee.id, month)),
  );
  const totals = payrollTotals(lines);
  const withRegister = lines.filter((line) => line.payableDays !== undefined);
  return {
    id,
    clientId,
    month,
    processedAt,
    lines,
    totalGross: totals.gross,
    totalPf: totals.pf,
    totalTds: totals.tds,
    totalNet: totals.net,
    ...(withRegister.length
      ? {
          attendanceCount: withRegister.length,
          totalPayableDays: round2(
            withRegister.reduce((sum, line) => sum + (line.payableDays ?? 0), 0),
          ),
        }
      : {}),
  };
}

/**
 * P-056 — the Pay Voucher a salary run leaves behind in the books.
 *
 * Tally raises this itself when a payroll is processed, and the reason it matters is the
 * day book: a firm that pays ₹4,12,000 of salary a month must see one salary document, not
 * nothing until someone types a journal. The shape is the standard one —
 *
 *   Dr Salaries            gross
 *     Cr Provident Fund Payable   pf deducted
 *     Cr TDS payable              tax deducted at source
 *     Cr Bank / Cash              the money that actually left
 *
 * which balances by construction because gross − pf − tds is exactly the net the run
 * computed. Gross is the voucher total so the expense, the budget against it (P-185) and
 * the Form 16 figure (which reads `salaryRuns`) all agree.
 */
export interface PayrollVoucherDraft {
  id: string;
  number: string;
  date: ISODate;
  paymentMode?: 'bank' | 'cash';
  expenseHead?: string;
  pfHead?: string;
  tdsHead?: string;
}

export function buildPayrollVoucher(run: SalaryRun, draft: PayrollVoucherDraft): Voucher {
  const mode = draft.paymentMode ?? 'bank';
  const expenseHead = draft.expenseHead ?? PAYROLL_HEADS.expense;
  const pfHead = draft.pfHead ?? PAYROLL_HEADS.pf;
  const tdsHead = draft.tdsHead ?? PAYROLL_HEADS.tds;
  const netHead = mode === 'cash' ? 'Cash' : 'Bank';
  const lines: VoucherLine[] = [
    { ledgerName: expenseHead, taxable: run.totalGross, gstRate: 0 },
  ];
  if (run.totalPf) {
    lines.push({
      ledgerName: pfHead,
      taxable: run.totalPf,
      gstRate: 0,
      narration: 'PF deducted from employees',
    });
  }
  if (run.totalTds) {
    lines.push({
      ledgerName: tdsHead,
      taxable: run.totalTds,
      gstRate: 0,
      narration: 'TDS on salary',
    });
  }
  if (run.totalNet) {
    lines.push({
      ledgerName: netHead,
      taxable: run.totalNet,
      gstRate: 0,
      narration: `Net salary paid to ${run.lines.length} ${run.lines.length === 1 ? 'employee' : 'employees'}`,
    });
  }
  const note = run.totalPayableDays
    ? `${run.lines.length} employees · ${run.totalPayableDays} paid days`
    : `${run.lines.length} employees · full month`;
  return {
    id: draft.id,
    clientId: run.clientId,
    number: draft.number,
    type: 'payroll',
    date: draft.date,
    partyName: `Payroll · ${monthLabel(run.month)}`,
    narration: `Salary run ${monthLabel(run.month)} · ${note}`,
    lines,
    subtotal: run.totalGross,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: run.totalGross,
    createdAt: run.processedAt,
    paymentMode: mode,
    status: 'posted',
    postedAt: run.processedAt,
  };
}

/** Employees whose month has no register row, so the screen can say the run was full-month. */
export function missingRegister(
  dataset: ErpDataset,
  month: string,
): { employee: Employee; record?: AttendanceRecord }[] {
  return dataset.employees
    .filter((employee) => employee.active)
    .map((employee) => ({
      employee,
      record: attendanceRow(dataset.attendance, employee.id, month),
    }))
    .filter((entry) => !entry.record);
}

export function monthLabel(month: string): string {
  const [year, mon] = month.split('-').map(Number);
  if (!year || !mon) return month;
  return new Date(Date.UTC(year, mon - 1, 1)).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function prevMonth(month: string): string {
  const [year, mon] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, mon - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthlyPayrollCost(dataset: ErpDataset): number {
  return round2(
    dataset.employees
      .filter((employee) => employee.active)
      .reduce((sum, employee) => sum + employee.monthlySalary, 0),
  );
}

/**
 * P-057 — the days a month offers on a six-day week. The register pre-fills with this
 * because it is the number an operator would otherwise count on their fingers; a firm that
 * runs Sundays or shuts on Saturdays edits the row, and the row is what the pay follows.
 */
export function standardWorkingDays(month: string): number {
  const [year, mon] = month.split('-').map(Number);
  if (!year || !mon) return 0;
  const days = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  let count = 0;
  for (let day = 1; day <= days; day += 1) {
    if (new Date(Date.UTC(year, mon - 1, day)).getUTCDay() !== 0) count += 1;
  }
  return count;
}

/**
 * The date a Pay Voucher is raised on: the last day of the salary month, never later than
 * today. A run for a closed month therefore lands inside that month, which is what keeps
 * the salary expense in the period the attendance belongs to.
 */
export function payrollVoucherDate(month: string, today: ISODate): ISODate {
  const [year, mon] = month.split('-').map(Number);
  if (!year || !mon) return today;
  const last = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10) as ISODate;
  return last > today ? today : last;
}

/**
 * The gates a Pay Voucher has to clear, the same ones voucher entry applies to
 * any posting: a locked period and a month whose GST return is already filed.
 * Returns the reason the run may not post, or null when it is clear.
 */
export function payrollPostingGate(dataset: ErpDataset, date: ISODate): string | null {
  const lock = periodLockGate(dataset, date);
  if (lock.blocked) return lock.note;
  const filed = filedPeriodGate(dataset, date);
  return filed.blocked ? filed.path : null;
}
