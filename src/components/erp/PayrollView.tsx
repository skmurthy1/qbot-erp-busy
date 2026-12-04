/**
 * §31 Payroll — employee master, the attendance register, and the monthly salary run.
 *
 * UI-317 Payroll voucher (P-056) · UI-318 Attendance vs salary (P-057) ·
 * UI-251 Attendance / Payroll vouchers (P-181)
 *
 * Three tabs because that is the order the work is actually done in: the master is set up
 * once, the month's attendance is kept every month, and the run turns both into money — and
 * since pass 9, into a Pay Voucher in the day book too. The run used to stop at a payslip,
 * which left a firm paying salaries with no salary expense in its books until someone typed
 * a journal by hand.
 */
import { Pencil, Plus, Printer, Trash2, Users, ClipboardList } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { AttendanceRecord, Employee } from '@/types/erp';
import { cn } from '@/lib/cn';
import { flushCloudWithin } from '@/lib/cloudFlush';
import { nowISO } from '@/lib/date';
import { uid } from '@/lib/id';
import { nextVoucherNumber } from '@/lib/gst';
import {
  attendanceRow,
  buildPayrollVoucher,
  buildSalaryRun,
  monthLabel,
  monthlyPayrollCost,
  payrollPostingGate,
  payrollVoucherDate,
  salaryLine,
  standardWorkingDays,
} from '@/lib/payroll';
import { formatINR, formatINRDecimal, round2, toNumber } from '@/lib/money';
import { printPayslip } from '@/lib/print';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type TabId = 'employees' | 'attendance' | 'runs';

interface EmployeeDraft {
  name: string;
  designation: string;
  department: string;
  phone: string;
  pan: string;
  uan: string;
  bankAccount: string;
  joinDate: string;
  monthlySalary: string;
  tdsPercent: string;
}

const EMPTY_EMPLOYEE: EmployeeDraft = {
  name: '',
  designation: '',
  department: '',
  phone: '',
  pan: '',
  uan: '',
  bankAccount: '',
  joinDate: '',
  monthlySalary: '',
  tdsPercent: '0',
};

function toEmployee(draft: EmployeeDraft, clientId: string, id: string): Employee {
  return {
    id,
    clientId,
    name: draft.name.trim(),
    designation: draft.designation.trim() || 'Staff',
    department: draft.department.trim() || undefined,
    phone: draft.phone.trim() || undefined,
    pan: draft.pan.trim().toUpperCase() || undefined,
    uan: draft.uan.trim() || undefined,
    bankAccount: draft.bankAccount.trim() || undefined,
    joinDate: (draft.joinDate || nowISO().slice(0, 10)) as ISODate,
    monthlySalary: toNumber(draft.monthlySalary),
    tdsPercent: toNumber(draft.tdsPercent),
    active: true,
  };
}

export function PayrollView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('employees');
  const [draft, setDraft] = useState<EmployeeDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftError, setDraftError] = useState('');
  const [runMonth, setRunMonth] = useState(today.slice(0, 7));
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const [attMonth, setAttMonth] = useState(today.slice(0, 7));
  const [attError, setAttError] = useState('');
  /** P-057 — edits not yet written to the register, keyed by employee id. */
  const [attChanges, setAttChanges] = useState<
    Record<string, { working: string; present: string; lop: string }>
  >({});
  const runningRef = useRef(false);

  const employees = dataset.employees;
  const active = useMemo(
    () => employees.filter((employee) => employee.active),
    [employees],
  );
  const runs = useMemo(
    () => dataset.salaryRuns.slice().sort((a, b) => b.month.localeCompare(a.month)),
    [dataset.salaryRuns],
  );
  const cost = useMemo(() => monthlyPayrollCost(dataset), [dataset]);
  const lastRun = runs[0];
  const runExists = runs.some((run) => run.month === runMonth);
  const monthAttendance = useMemo(
    () => dataset.attendance.filter((row) => row.month === attMonth),
    [dataset.attendance, attMonth],
  );
  const runAttendance = useMemo(
    () => dataset.attendance.filter((row) => row.month === runMonth),
    [dataset.attendance, runMonth],
  );
  const runPreview = useMemo(() => {
    const lines = active.map((employee) =>
      salaryLine(employee, attendanceRow(runAttendance, employee.id, runMonth)),
    );
    return {
      count: active.length,
      gross: round2(lines.reduce((sum, line) => sum + line.gross, 0)),
      net: round2(lines.reduce((sum, line) => sum + line.net, 0)),
      onRegister: lines.filter((line) => line.payableDays !== undefined).length,
    };
  }, [active, runAttendance, runMonth]);

  const openCreate = () => {
    setDraft({ ...EMPTY_EMPLOYEE, joinDate: today });
    setEditingId(null);
    setDraftError('');
  };

  const openEdit = (employee: Employee) => {
    setDraft({
      name: employee.name,
      designation: employee.designation,
      department: employee.department ?? '',
      phone: employee.phone ?? '',
      pan: employee.pan ?? '',
      uan: employee.uan ?? '',
      bankAccount: employee.bankAccount ?? '',
      joinDate: employee.joinDate,
      monthlySalary: String(employee.monthlySalary),
      tdsPercent: String(employee.tdsPercent),
    });
    setEditingId(employee.id);
    setDraftError('');
  };

  const saveEmployee = () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setDraftError('Employee name is required.');
      return;
    }
    if (!(toNumber(draft.monthlySalary) > 0)) {
      setDraftError('Monthly gross salary must be above zero.');
      return;
    }
    if (editingId) {
      const existing = employees.find((employee) => employee.id === editingId);
      if (!existing) return;
      dispatch({
        type: 'payroll/employee-update',
        clientId: client.id,
        employee: toEmployee(draft, client.id, editingId),
      });
      toast(`${draft.name.trim()} updated`, 'success');
    } else {
      dispatch({
        type: 'payroll/employee-create',
        clientId: client.id,
        employee: toEmployee(draft, client.id, uid('emp')),
      });
      toast(`${draft.name.trim()} added to payroll`, 'success');
    }
    setDraft(null);
    setEditingId(null);
  };

  const runPayroll = async () => {
    if (runningRef.current) return;
    if (active.length === 0) {
      toast('Add employees before running payroll.', 'error');
      return;
    }
    // P-056 — the run and its Pay Voucher are one write. The voucher number comes from the
    // same sequence generator the entry screen uses, so an alternating Pay Voucher keeps the
    // series intact, and the date is the month end so the expense stays in its own period.
    const date = payrollVoucherDate(runMonth, today);
    const gate = payrollPostingGate(dataset, date);
    if (gate) {
      toast(`Payroll not posted — ${gate}`, 'error');
      return;
    }
    const base = buildSalaryRun(uid('run'), client.id, runMonth, active, nowISO(), runAttendance);
    const number = nextVoucherNumber(dataset.vouchers, 'payroll', date);
    const voucherId = uid('vch');
    const run: typeof base & { voucherId: string; voucherNumber: string } = {
      ...base,
      voucherId,
      voucherNumber: number,
    };
    const voucher = buildPayrollVoucher(run, { id: voucherId, number, date });
    runningRef.current = true;
    try {
      dispatch({ type: 'payroll/run-create', clientId: client.id, run, voucher });
      await flushCloudWithin();
      setExpandedRun(run.id);
      toast(
        `Payroll for ${monthLabel(runMonth)} processed · net ${formatINR(run.totalNet)} · posted as ${number}`,
        'success',
      );
    } finally {
      runningRef.current = false;
    }
  };

  /**
   * P-057 — one row per employee for the month being entered, carrying the stored values,
   * any unsaved edits on top of them, and the pay the register would produce.
   */
  const attRows = useMemo(() => {
    const std = standardWorkingDays(attMonth);
    return active.map((employee) => {
      const stored = attendanceRow(monthAttendance, employee.id, attMonth);
      const change = attChanges[employee.id];
      const working = change?.working ?? String(stored?.workingDays ?? std);
      const present =
        change?.present ??
        String(stored ? Math.max(0, (stored.workingDays ?? 0) - (stored.lopDays ?? 0)) : std);
      const lop = change?.lop ?? String(stored?.lopDays ?? 0);
      const record: AttendanceRecord = {
        id: stored?.id ?? '',
        clientId: client.id,
        employeeId: employee.id,
        month: attMonth,
        workingDays: toNumber(working),
        presentDays: toNumber(present),
        lopDays: toNumber(lop),
      };
      const dirty =
        !stored ||
        stored.workingDays !== record.workingDays ||
        stored.presentDays !== record.presentDays ||
        stored.lopDays !== record.lopDays;
      return {
        employee,
        stored,
        working,
        present,
        lop,
        record,
        dirty,
        preview: salaryLine(employee, record),
      };
    });
  }, [active, attChanges, attMonth, client.id, monthAttendance]);
  const dirtyCount = attRows.filter((row) => row.dirty).length;
  const attLopDays = round2(attRows.reduce((sum, row) => sum + row.record.lopDays, 0));
  const attSaving = round2(
    attRows.reduce(
      (sum, row) => sum + (row.employee.monthlySalary - row.preview.gross),
      0,
    ),
  );

  const setAtt = (employeeId: string, field: 'working' | 'present' | 'lop', value: string) => {
    const clean = value.replace(/[^\d]/g, '');
    setAttError('');
    setAttChanges((current) => {
      const row = attRows.find((entry) => entry.employee.id === employeeId);
      const working = field === 'working' ? toNumber(clean) : toNumber(row?.working ?? '0');
      const next = {
        working: String(field === 'working' ? clean : (row?.working ?? '')),
        present: row?.present ?? '',
        lop: row?.lop ?? '',
      };
      // A register is one fact stated twice: the days paid and the days lost add up to the
      // days the month had. Whichever box the operator types in, the other follows, so a row
      // can never say "26 working, 26 present, 4 LOP".
      if (field === 'lop') {
        const lop = Math.min(working, toNumber(clean));
        next.lop = String(lop);
        next.present = String(Math.max(0, working - lop));
      } else if (field === 'present') {
        const present = Math.min(working, toNumber(clean));
        next.present = String(present);
        next.lop = String(Math.max(0, working - present));
      } else {
        const lop = Math.min(working, toNumber(row?.lop ?? '0'));
        next.lop = String(lop);
        next.present = String(Math.max(0, working - lop));
      }
      return { ...current, [employeeId]: next };
    });
  };

  const fillStandardMonth = () => {
    const std = String(standardWorkingDays(attMonth));
    setAttError('');
    setAttChanges(
      Object.fromEntries(
        active.map((employee) => [
          employee.id,
          { working: std, present: std, lop: '0' },
        ]),
      ),
    );
  };

  const saveRegister = () => {
    const bad = attRows.find(
      (row) => row.dirty && (row.record.workingDays <= 0 || row.record.presentDays + row.record.lopDays > row.record.workingDays),
    );
    if (bad) {
      setAttError(
        bad.record.workingDays <= 0
          ? `${bad.employee.name}: working days must be at least 1. Leave a row unsaved to pay a full month.`
          : `${bad.employee.name}: ${bad.record.presentDays} present + ${bad.record.lopDays} loss-of-pay is more than the ${bad.record.workingDays} working days in ${monthLabel(attMonth)}.`,
      );
      return;
    }
    const pending = attRows.filter((row) => row.dirty);
    if (pending.length === 0) {
      toast(`Nothing to save — ${monthLabel(attMonth)} is already recorded.`, 'error');
      return;
    }
    for (const row of pending) {
      dispatch({
        type: 'payroll/attendance-set',
        clientId: client.id,
        record: {
          ...row.record,
          id: row.record.id || uid('att'),
          holidayDays: Math.max(0, row.record.workingDays - row.record.presentDays - row.record.lopDays),
          updatedAt: nowISO(),
        },
      });
    }
    setAttChanges({});
    toast(
      `${pending.length} ${pending.length === 1 ? 'row' : 'rows'} saved for ${monthLabel(attMonth)}`,
      'success',
    );
  };

  return (
    <div className="space-y-4">
      <Tabs
        ariaLabel="Payroll sections"
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        items={[
          { id: 'employees', label: 'Employees', count: employees.length },
          { id: 'attendance', label: 'Attendance', count: monthAttendance.length },
          { id: 'runs', label: 'Salary runs', count: runs.length },
        ]}
      />

      {tab === 'employees' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Active employees"
              value={String(employees.filter((employee) => employee.active).length)}
              note={`${employees.length} on the payroll master`}
            />
            <KpiCard label="Monthly payroll cost" value={formatINR(cost)} note="Gross, all employees" />
            <KpiCard
              label="Next run"
              value={monthLabel(today.slice(0, 7))}
              note={
                runs.some((run) => run.month === today.slice(0, 7))
                  ? 'Already processed'
                  : runPreview.count
                    ? `${runPreview.count} employees · net ${formatINR(runPreview.net)}`
                    : 'No active employees'
              }
            />
            <KpiCard
              label="Last processed"
              value={lastRun ? monthLabel(lastRun.month) : '—'}
              note={lastRun ? `Net ${formatINR(lastRun.totalNet)}` : 'No runs yet'}
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div>
                <h2 className="font-serif text-base">Employees</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Payroll master — gross salary, TDS slab and bank details per employee.
                </p>
              </div>
              <Button size="sm" onClick={openCreate}>
                <Plus className="size-3.5" />
                Add employee
              </Button>
            </div>
            <Table minWidth={900}>
              <THead>
                <tr>
                  <Th>Employee</Th>
                  <Th>Contact</Th>
                  <Th>Joined</Th>
                  <Th align="right">Gross / month</Th>
                  <Th align="right">Net / month</Th>
                  <Th>Status</Th>
                  <Th align="right">Actions</Th>
                </tr>
              </THead>
              <tbody>
                {employees.length === 0 ? (
                  <tr>
                    <Td colSpan={7} className="text-center text-muted-foreground">
                      No employees yet — add your first one to run payroll.
                    </Td>
                  </tr>
                ) : (
                  employees.map((employee) => {
                    const line = salaryLine(employee);
                    return (
                      <Tr key={employee.id}>
                        <Td>
                          <p className="text-xs font-medium">{employee.name}</p>
                          <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                            {employee.designation}
                            {employee.department ? ` · ${employee.department}` : ''}
                          </p>
                        </Td>
                        <Td>
                          <p className="text-xs">{employee.phone ?? '—'}</p>
                          <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                            {employee.pan ?? 'no PAN'}
                          </p>
                        </Td>
                        <Td>
                          <p className="text-xs">{employee.joinDate}</p>
                        </Td>
                        <Td align="right" mono>
                          {formatINRDecimal(employee.monthlySalary)}
                        </Td>
                        <Td align="right" mono>
                          {formatINRDecimal(line.net)}
                        </Td>
                        <Td>
                          <span
                            className={cn(
                              'font-mono text-[10px] uppercase tracking-[0.12em]',
                              employee.active ? 'text-brand-green' : 'text-muted-foreground',
                            )}
                          >
                            {employee.active ? 'Active' : 'Inactive'}
                          </span>
                        </Td>
                        <Td align="right">
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="Edit employee"
                              aria-label={`Edit ${employee.name}`}
                              onClick={() => openEdit(employee)}
                              className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                              <Pencil className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Remove employee"
                              aria-label={`Remove ${employee.name}`}
                              onClick={() => {
                                dispatch({
                                  type: 'payroll/employee-delete',
                                  clientId: client.id,
                                  employeeId: employee.id,
                                });
                                toast(`${employee.name} removed from payroll`, 'success');
                              }}
                              className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </span>
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </tbody>
            </Table>
            <p className="border-t border-border px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Net = gross − PF (12% of 50% basic) − TDS · the Attendance tab re-prices gross on paid days
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'attendance' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Register month"
              value={monthLabel(attMonth)}
              note={`${standardWorkingDays(attMonth)} working days on a Mon–Sat week`}
            />
            <KpiCard
              label="On the register"
              value={`${attRows.filter((row) => row.stored).length} of ${active.length}`}
              note={
                active.length === 0
                  ? 'No active employees'
                  : attRows.some((row) => !row.stored)
                    ? `${attRows.filter((row) => !row.stored).length} will be paid a full month`
                    : 'Every employee entered'
              }
            />
            <KpiCard
              label="Loss-of-pay days"
              value={String(attLopDays)}
              note="Days the month is not paying for"
            />
            <KpiCard
              label="Gross this month"
              value={formatINR(round2(attRows.reduce((sum, row) => sum + row.preview.gross, 0)))}
              note={
                attSaving > 0
                  ? `${formatINR(attSaving)} below full-month cost`
                  : 'Full monthly gross'
              }
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3">
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Month
                </span>
                <input
                  type="month"
                  value={attMonth}
                  max={today.slice(0, 7)}
                  onChange={(event) => {
                    setAttMonth(event.target.value);
                    setAttChanges({});
                    setAttError('');
                  }}
                  className="mt-1 h-9 w-44 rounded-sm border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={fillStandardMonth} disabled={!active.length}>
                  <ClipboardList className="size-3.5" />
                  Mark all present
                </Button>
                <Button size="sm" onClick={saveRegister} disabled={!dirtyCount}>
                  Save register{dirtyCount ? ` (${dirtyCount})` : ''}
                </Button>
              </div>
            </div>

            <Table minWidth={900}>
              <THead>
                <tr>
                  <Th>Employee</Th>
                  <Th align="right">Working</Th>
                  <Th align="right">Present</Th>
                  <Th align="right">LOP</Th>
                  <Th align="right">Paid days</Th>
                  <Th align="right">Gross</Th>
                  <Th align="right">Net pay</Th>
                  <Th>Register</Th>
                </tr>
              </THead>
              <tbody>
                {attRows.length === 0 ? (
                  <tr>
                    <Td colSpan={8} className="text-center text-muted-foreground">
                      No active employees — add them on the Employees tab before keeping attendance.
                    </Td>
                  </tr>
                ) : (
                  attRows.map((row) => (
                    <Tr key={row.employee.id}>
                      <Td>
                        <p className="text-xs font-medium">{row.employee.name}</p>
                        <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                          {row.employee.designation} · full month {formatINR(row.employee.monthlySalary)}
                        </p>
                      </Td>
                      <Td align="right">
                        <input
                          type="number"
                          min={0}
                          aria-label={`Working days for ${row.employee.name}`}
                          value={row.working}
                          onChange={(event) => setAtt(row.employee.id, 'working', event.target.value)}
                          className="h-8 w-16 rounded-sm border border-border bg-background px-2 text-right font-mono text-xs tabular-nums outline-none focus:border-primary"
                        />
                      </Td>
                      <Td align="right">
                        <input
                          type="number"
                          min={0}
                          aria-label={`Days present for ${row.employee.name}`}
                          value={row.present}
                          onChange={(event) => setAtt(row.employee.id, 'present', event.target.value)}
                          className="h-8 w-16 rounded-sm border border-border bg-background px-2 text-right font-mono text-xs tabular-nums outline-none focus:border-primary"
                        />
                      </Td>
                      <Td align="right">
                        <input
                          type="number"
                          min={0}
                          aria-label={`Loss of pay days for ${row.employee.name}`}
                          value={row.lop}
                          onChange={(event) => setAtt(row.employee.id, 'lop', event.target.value)}
                          className="h-8 w-16 rounded-sm border border-border bg-background px-2 text-right font-mono text-xs tabular-nums outline-none focus:border-brand-red"
                        />
                      </Td>
                      <Td align="right" mono>
                        {row.preview.payableDays ?? row.record.workingDays}
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(row.preview.gross)}
                      </Td>
                      <Td align="right" mono className="font-medium">
                        {formatINRDecimal(row.preview.net)}
                      </Td>
                      <Td>
                        <span
                          className={cn(
                            'font-mono text-[10px] uppercase tracking-[0.12em]',
                            row.dirty
                              ? 'text-brand-amber'
                              : row.stored
                                ? 'text-brand-green'
                                : 'text-muted-foreground',
                          )}
                        >
                          {row.dirty ? (row.stored ? 'Edited' : 'New') : row.stored ? 'Saved' : 'Full month'}
                        </span>
                      </Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>

            {attError ? <p className="px-4 pb-1 text-xs text-brand-red">{attError}</p> : null}
            <p className="border-t border-border px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              P-057 attendance vs salary · a saved row re-prices gross, PF and TDS on the paid days
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'runs' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Runs processed"
              value={String(runs.length)}
              note={lastRun ? `Latest ${monthLabel(lastRun.month)}` : 'None yet'}
            />
            <KpiCard
              label="Total net paid"
              value={formatINR(runs.reduce((sum, run) => sum + run.totalNet, 0))}
              note="Across all runs"
            />
            <KpiCard
              label="PF deducted"
              value={formatINR(runs.reduce((sum, run) => sum + run.totalPf, 0))}
              note="Employer + employee share"
            />
            <KpiCard
              label="TDS deducted"
              value={formatINR(runs.reduce((sum, run) => sum + run.totalTds, 0))}
              note="Deposited as TDS on salary"
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="grid gap-2 px-4 py-3 sm:grid-cols-[auto_1fr_auto] sm:items-end">
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Salary month
                </span>
                <input
                  type="month"
                  value={runMonth}
                  max={today.slice(0, 7)}
                  onChange={(event) => setRunMonth(event.target.value)}
                  className="mt-1 h-9 w-44 rounded-sm border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
                />
              </label>
              <p className="self-end pb-1 text-xs text-muted-foreground">
                {runExists
                  ? `${monthLabel(runMonth)} is already processed — pick another month.`
                  : `Will pay ${runPreview.count} employees · gross ${formatINR(runPreview.gross)} · net ${formatINR(runPreview.net)}${
                      runPreview.onRegister
                        ? ` · ${runPreview.onRegister} on the attendance register`
                        : ' · no attendance kept, full month'
                    }`}
              </p>
              <Button size="sm" onClick={runPayroll} disabled={runExists || runPreview.count === 0}>
                <Users className="size-3.5" />
                Run payroll
              </Button>
            </div>
          </section>

          {runs.map((run) => (
            <section key={run.id} className="rounded-sm border border-border bg-card">
              <button
                type="button"
                aria-expanded={expandedRun === run.id}
                onClick={() => setExpandedRun(expandedRun === run.id ? null : run.id)}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left"
              >
                <div>
                  <h2 className="font-serif text-base">{monthLabel(run.month)}</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {run.lines.length} employees · processed {run.processedAt.slice(0, 10)}
                    {run.totalPayableDays
                      ? ` · ${run.totalPayableDays} paid days across ${run.attendanceCount} on register`
                      : ' · full month, no attendance kept'}
                  </p>
                  {run.voucherNumber ? (
                    <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-brand-green">
                      Pay Voucher {run.voucherNumber} posted
                    </p>
                  ) : null}
                </div>
                <div className="flex gap-5 font-mono text-xs">
                  <span className="text-muted-foreground">
                    Gross <span className="ml-1 text-foreground">{formatINR(run.totalGross)}</span>
                  </span>
                  <span className="text-muted-foreground">
                    PF <span className="ml-1 text-foreground">{formatINR(run.totalPf)}</span>
                  </span>
                  <span className="text-muted-foreground">
                    TDS <span className="ml-1 text-foreground">{formatINR(run.totalTds)}</span>
                  </span>
                  <span className="text-muted-foreground">
                    Net{' '}
                    <span className="ml-1 font-semibold text-foreground">
                      {formatINR(run.totalNet)}
                    </span>
                  </span>
                </div>
              </button>
              {expandedRun === run.id ? (
                <Table minWidth={860}>
                  <THead>
                    <tr>
                      <Th>Employee</Th>
                      <Th align="right">Days</Th>
                      <Th align="right">Gross</Th>
                      <Th align="right">PF</Th>
                      <Th align="right">TDS</Th>
                      <Th align="right">Net pay</Th>
                      <Th align="right">Payslip</Th>
                    </tr>
                  </THead>
                  <tbody>
                    {run.lines.map((line) => {
                      const employee = employees.find(
                        (entry) => entry.id === line.employeeId,
                      );
                      return (
                        <Tr key={line.employeeId}>
                          <Td>
                            <p className="text-xs font-medium">{line.name}</p>
                            <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                              {line.designation}
                            </p>
                          </Td>
                          <Td align="right" mono>
                            {line.payableDays
                              ? `${line.payableDays} / ${line.workingDays}`
                              : '—'}
                            {line.lopDays ? (
                              <span className="ml-1 text-[9px] text-brand-red">
                                −{line.lopDays}
                              </span>
                            ) : null}
                          </Td>
                          <Td align="right" mono>
                            {formatINRDecimal(line.gross)}
                          </Td>
                          <Td align="right" mono className="text-brand-red">
                            {formatINRDecimal(line.pf)}
                          </Td>
                          <Td align="right" mono className="text-brand-red">
                            {formatINRDecimal(line.tds)}
                          </Td>
                          <Td align="right" mono className="font-medium">
                            {formatINRDecimal(line.net)}
                          </Td>
                          <Td align="right">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!employee}
                              onClick={() =>
                                employee &&
                                printPayslip(
                                  client,
                                  employee,
                                  line,
                                  monthLabel(run.month),
                                )
                              }
                            >
                              <Printer className="size-3.5" />
                              Print
                            </Button>
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
              ) : null}
            </section>
          ))}

          {runs.length === 0 ? (
            <Table minWidth={600}>
              <tbody>
                <tr>
                  <Td colSpan={6} className="text-center text-muted-foreground">
                    No salary runs yet — pick a month above and run payroll.
                  </Td>
                </tr>
              </tbody>
            </Table>
          ) : null}
        </div>
      ) : null}

      <Dialog
        open={draft !== null}
        onClose={() => {
          setDraft(null);
          setEditingId(null);
        }}
        title={editingId ? 'Edit employee' : 'Add employee'}
        description="Gross salary drives PF and TDS; net pay shows on the payslip."
        size="lg"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setEditingId(null);
              }}
            >
              Cancel
            </Button>
            <Button onClick={saveEmployee}>{editingId ? 'Save changes' : 'Add employee'}</Button>
          </>
        }
      >
        {draft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name *" htmlFor="emp-name">
                <Input
                  id="emp-name"
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  placeholder="Full name"
                  data-autofocus
                />
              </Field>
              <Field label="Designation" htmlFor="emp-designation">
                <Input
                  id="emp-designation"
                  value={draft.designation}
                  onChange={(event) => setDraft({ ...draft, designation: event.target.value })}
                  placeholder="e.g. Store manager"
                />
              </Field>
              <Field label="Department" htmlFor="emp-department">
                <Input
                  id="emp-department"
                  value={draft.department}
                  onChange={(event) => setDraft({ ...draft, department: event.target.value })}
                  placeholder="e.g. Sales"
                />
              </Field>
              <Field label="Phone" htmlFor="emp-phone">
                <Input
                  id="emp-phone"
                  value={draft.phone}
                  onChange={(event) =>
                    setDraft({ ...draft, phone: event.target.value.replace(/[^\d]/g, '') })
                  }
                  placeholder="10-digit mobile"
                />
              </Field>
              <Field label="PAN" htmlFor="emp-pan">
                <Input
                  id="emp-pan"
                  value={draft.pan}
                  onChange={(event) => setDraft({ ...draft, pan: event.target.value.toUpperCase() })}
                  placeholder="ABCDE1234F"
                  className="font-mono"
                />
              </Field>
              <Field label="UAN" htmlFor="emp-uan">
                <Input
                  id="emp-uan"
                  value={draft.uan}
                  onChange={(event) =>
                    setDraft({ ...draft, uan: event.target.value.replace(/[^\d]/g, '') })
                  }
                  placeholder="PF universal account no."
                  className="font-mono"
                />
              </Field>
              <Field label="Bank account" htmlFor="emp-bank">
                <Input
                  id="emp-bank"
                  value={draft.bankAccount}
                  onChange={(event) => setDraft({ ...draft, bankAccount: event.target.value })}
                  placeholder="Salary transfer account"
                  className="font-mono"
                />
              </Field>
              <Field label="Join date" htmlFor="emp-join">
                <Input
                  id="emp-join"
                  type="date"
                  value={draft.joinDate}
                  onChange={(event) => setDraft({ ...draft, joinDate: event.target.value })}
                />
              </Field>
              <Field label="Monthly gross ₹ *" htmlFor="emp-salary">
                <Input
                  id="emp-salary"
                  inputMode="decimal"
                  value={draft.monthlySalary}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      monthlySalary: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="30000"
                  className="font-mono tabular-nums"
                />
              </Field>
              <Field label="TDS %" htmlFor="emp-tds">
                <Input
                  id="emp-tds"
                  inputMode="decimal"
                  value={draft.tdsPercent}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      tdsPercent: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="0"
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
            {draftError ? (
              <p className="text-xs text-brand-red">{draftError}</p>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
