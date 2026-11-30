import {
  Banknote,
  Check,
  Download,
  FileCheck2,
  FileJson,
  Plus,
  ShieldCheck,
  Stamp,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input, inputClasses } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { formatDate, nowISO } from '@/lib/date';
import { formatINR, round2 } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset, TdsChallan } from '@/types/erp';
import {
  CHALLAN_HEADS,
  TCS_TYPES,
  TDS_SECTIONS,
  allDeductions,
  challanBalance,
  challanMajorHeadOf,
  challanPeriod,
  challanSectionOf,
  challanSubHeadOf,
  challanTagIssue,
  complianceEvent,
  depositDueDate,
  financialYearStartYear,
  impliedCollections,
  isValidTan,
  matchDeductees,
  panFromGstin,
  parseTracesCsv,
  periodTag,
  quarterOf,
  quarterWindow,
  readComplianceEvents,
  searchSections,
  statementDueDate,
  validateChallan,
  type QuarterId,
} from '@/lib/tds';
import {
  ANNEXURE_HEADERS,
  CERTIFICATE_PAIRS,
  CORRECTION_SCOPE,
  FAMILY_FORMS,
  FORM_141_NATURES,
  FIFTEEN_CB_VALID_DAYS,
  RULE_37BB_LIMIT,
  TDS_MASTER_VERSION,
  TDS_SCHEMA_VERSION,
  build15CA,
  build15CB,
  buildCertificate,
  buildCorrection,
  buildForm141,
  buildStatement,
  canReleaseFunds,
  certificateTiming,
  determine15CAPart,
  familyForm,
  fySectionSummary,
  prepareQuarterly,
  readFiledStatements,
  statementDiagnostics,
  statementFilingRecord,
  tracesImportEvent,
  type CorrectionKind,
  type DeductorIdentity,
  type FifteenCbCertificate,
  type RemittanceRecord,
  type StatementFamily,
  type TdsFormArtifact,
} from '@/lib/tdsForms';

type TabId =
  | 'books'
  | 'challans'
  | 'statements'
  | 'form141'
  | 'traces'
  | 'certificates'
  | 'foreign'
  | 'master';

const QUARTERS: QuarterId[] = ['Q1', 'Q2', 'Q3', 'Q4'];

/** `2025` → `2025-26`; the register labels a period the way Tally and BUSY do. */
const fyLabel = (startYear: number) => `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;

function Banner({ tone = 'amber', children }: { tone?: 'amber' | 'red' | 'green'; children: ReactNode }) {
  const classes =
    tone === 'red'
      ? 'border-brand-red/40 bg-brand-red/[0.06] text-brand-red'
      : tone === 'green'
        ? 'border-brand-green/40 bg-brand-green/[0.06] text-brand-green'
        : 'rounded-sm border-amber-300 bg-amber-50 text-amber-900';
  return (
    <div className={cn('flex items-start gap-2 rounded-sm border p-3 text-sm', classes)}>
      <TriangleAlert className="size-4 shrink-0" aria-hidden />
      <div className="space-y-1 leading-relaxed">{children}</div>
    </div>
  );
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-serif text-lg">{children}</h3>
      {action ?? null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-sm border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
      {children}
    </p>
  );
}

const STATUS_TONE: Record<string, string> = {
  recorded: 'text-brand-green',
  implied: 'text-brand-amber',
  missing: 'text-brand-red',
  not_triggered: 'text-muted-foreground',
};

/** Evidence strings are stored normalised so a pasted token matches (App. K.3). */
const norm = (value: string) => value.trim().toUpperCase();

/* ------------------------------------------------------------------ *
 * UI-601 — what the books imply, before anything is filed
 * ------------------------------------------------------------------ */

function DeductionBooks({ dataset, today }: { dataset: ErpDataset; today: ISODate }) {
  const [scope, setScope] = useState<'all' | 'missing' | 'collections'>('all');
  const deductions = useMemo(() => allDeductions(dataset), [dataset]);
  const collections = useMemo(() => impliedCollections(dataset), [dataset]);

  const rows = deductions.filter((row) => row.status !== 'not_triggered');
  const missing = rows.filter((row) => row.status === 'missing');
  const deducted = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  const collected = round2(collections.reduce((sum, row) => sum + row.amount, 0));
  const escalated = new Set(rows.filter((row) => row.computation?.escalated).map((row) => row.partyName));
  const visible = scope === 'missing' ? missing : rows;

  const downloadCsv = () => {
    const table: (string | number)[][] = [
      ['Nexora Books · TDS / TCS as the books read them (UI-601)', dataset.period.label, `as of ${today}`],
      [],
      ['Voucher', 'Date', 'Party', 'Class', 'Section', 'Base', 'Rate %', 'Tax', 'Quarter', 'Status', 'Why'],
      ...rows.map((row) => [
        row.voucherNumber,
        row.date,
        row.partyName,
        row.partyClass,
        row.section,
        row.base ?? row.amount,
        row.rate ?? '',
        row.amount,
        row.quarter,
        row.status,
        row.reason,
      ]),
      [],
      ['TCS collected', '', '', '', '206C', '', '', collected],
      ...collections.map((row) => [
        row.voucherNumber,
        row.date,
        row.buyerName,
        row.code ?? '',
        `206C${row.code ? ` (${row.code})` : ''}`,
        row.base,
        row.rate,
        row.amount,
        row.quarter,
        row.source,
        row.note,
      ]),
    ];
    downloadText(`nexora-tds-books-${dataset.period.label}.csv`, toCsv(table), 'text/csv');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="TDS deducted" value={formatINR(deducted)} note={`${rows.length} section lines read from the books`} />
        <KpiCard
          label="Not deducted"
          value={String(missing.length)}
          note={missing.length ? 'Implied by the voucher, never booked' : 'Nothing the books imply is missing'}
        />
        <KpiCard label="TCS collected" value={formatINR(collected)} note={`${collections.length} taxable sale lines`} />
        <KpiCard
          label="On the 206AA rate"
          value={String(escalated.size)}
          note={escalated.size ? 'Parties without a usable PAN' : 'Every deductee has a live PAN'}
        />
      </div>

      {missing.length ? (
        <Banner>
          <p className="font-medium">
            {missing.length} voucher line{missing.length > 1 ? 's' : ''} imply a deduction that is not on the voucher (§30.5 line 2981).
          </p>
          <p className="text-xs">
            {missing
              .slice(0, 4)
              .map((row) => `${row.voucherNumber} · ${row.section} · ${formatINR(row.amount)}`)
              .join(' · ')}
            {missing.length > 4 ? ` · +${missing.length - 4} more` : ''}. Book the shortfall or record a reason — a statement
            that omits a triggered section becomes a demand, not a filing.
          </p>
        </Banner>
      ) : null}

      {escalated.size ? (
        <Banner>
          <p className="text-xs">
            u/s 206AA: {Array.from(escalated).slice(0, 5).join(', ')}
            {escalated.size > 5 ? ` and ${escalated.size - 5} more` : ''} have no usable PAN, so the engine applied the higher of
            the prescribed, in-force or 20% rate — except 194O and 194Q, which cap at 5% (§30.2 line 2933).
          </p>
        </Banner>
      ) : null}

      <SegmentedControl
        ariaLabel="Ledger scope"
        value={scope}
        onChange={(value) => setScope(value as typeof scope)}
        items={[
          { id: 'all', label: 'TDS lines', count: rows.length },
          { id: 'missing', label: 'Missing deductions', count: missing.length },
          { id: 'collections', label: 'TCS lines', count: collections.length },
        ]}
      />

      <SectionTitle
        action={
          <Button variant="secondary" size="sm" onClick={downloadCsv}>
            <Download className="size-3.5" />
            CSV
          </Button>
        }
      >
        {scope === 'collections' ? 'Collections the books carry' : 'Deductions the books imply'}
      </SectionTitle>

      {scope === 'collections' ? (
        collections.length ? (
          <Table minWidth={900}>
            <THead>
              <tr>
                <Th>Voucher</Th>
                <Th>Date</Th>
                <Th>Buyer</Th>
                <Th>Code</Th>
                <Th align="right">Base</Th>
                <Th align="right">Rate</Th>
                <Th align="right">TCS</Th>
                <Th>Statement</Th>
              </tr>
            </THead>
            <tbody>
              {collections.map((row) => (
                <Tr key={row.id}>
                  <Td mono>{row.voucherNumber}</Td>
                  <Td mono>{formatDate(row.date)}</Td>
                  <Td>{row.buyerName}</Td>
                  <Td mono>{row.code ?? '—'}</Td>
                  <Td mono align="right">{formatINR(row.base)}</Td>
                  <Td mono align="right">{row.rate}%</Td>
                  <Td mono align="right">{formatINR(row.amount)}</Td>
                  <Td mono>
                    {row.form} <span className="text-muted-foreground">({row.formLegacy})</span>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <Empty>No sale line trips a collection code. The item → code map lives on the stock item (§30.2 line 2936).</Empty>
        )
      ) : visible.length ? (
        <Table minWidth={980}>
          <THead>
            <tr>
              <Th>Voucher</Th>
              <Th>Date</Th>
              <Th>Party</Th>
              <Th>Section</Th>
              <Th align="right">Base</Th>
              <Th align="right">Rate</Th>
              <Th align="right">Tax</Th>
              <Th>Deposit due</Th>
              <Th>Status</Th>
            </tr>
          </THead>
          <tbody>
            {visible.map((row) => (
              <Tr key={row.id}>
                <Td mono>{row.voucherNumber}</Td>
                <Td mono>{formatDate(row.date)}</Td>
                <Td>
                  <p className="text-xs">{row.partyName}</p>
                  <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    {row.partyClass.replace('_', '-')} · {row.quarter}
                  </p>
                </Td>
                <Td mono>{row.section}</Td>
                <Td mono align="right">{formatINR(row.base ?? row.amount)}</Td>
                <Td mono align="right">{row.rate !== undefined ? `${row.rate}%` : '—'}</Td>
                <Td mono align="right">{formatINR(row.amount)}</Td>
                <Td mono>{row.computation?.dueDate ? formatDate(row.computation.dueDate) : depositDueDate(row.date)}</Td>
                <Td>
                  <span className={cn('font-mono text-[10px] uppercase tracking-[0.12em]', STATUS_TONE[row.status] ?? '')}>
                    {row.status}
                  </span>
                  {row.computation?.escalated ? (
                    <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-red">206AA uplift</p>
                  ) : null}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>
          {scope === 'missing'
            ? 'Every deduction the books imply is also booked. Nothing to carry into the statement.'
            : 'No posting in this period triggers a section. The rate master still governs the next voucher.'}
        </Empty>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * §30.3 — the challan register
 * ------------------------------------------------------------------ */

function ChallanRegister({
  dataset,
  clientId,
  today,
  quarter,
  fyStart,
}: {
  dataset: ErpDataset;
  clientId: string;
  today: ISODate;
  quarter: QuarterId;
  fyStart: number;
}) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({
    bsr: '',
    cin: '',
    depositDate: today,
    head: '194C - Contracts',
    quarter: quarter as string,
    amount: '',
  });

  const challans = dataset.tdsChallans ?? [];
  const deductions = useMemo(() => allDeductions(dataset), [dataset]);
  const balance = useMemo(
    () => challanBalance({ deductions, challans, quarter, fyStartYear: fyStart, today }),
    [deductions, challans, quarter, fyStart, today],
  );

  const validation = validateChallan({
    id: 'draft',
    bsr: draft.bsr,
    cin: draft.cin,
    depositDate: draft.depositDate,
    head: draft.head,
    quarter: draft.quarter,
    amount: Number(draft.amount) || 0,
  });
  const tagIssue = challanTagIssue({ depositDate: draft.depositDate });
  const draftFy = financialYearStartYear(draft.depositDate);

  const save = () => {
    if (!validation.ok || !draft.cin.trim() || !(Number(draft.amount) > 0)) {
      toast(validation.errors[0] ?? 'A challan needs a CIN and an amount above zero', 'error');
      return;
    }
    const challan: TdsChallan = {
      id: `ch-${nowISO().replace(/[^0-9]/g, '').slice(-12)}`,
      bsr: draft.bsr.trim(),
      cin: norm(draft.cin),
      depositDate: draft.depositDate,
      head: draft.head,
      quarter: draft.quarter,
      amount: round2(Number(draft.amount)),
    };
    dispatch({ type: 'tds/challan-add', clientId, challan });
    setOpen(false);
    setDraft({ ...draft, bsr: '', cin: '', amount: '' });
    toast(`Challan ${challan.cin} added to the register`, 'success');
  };

  const downloadCsv = () => {
    const table: (string | number)[][] = [
      ['Nexora Books · challan register (§30.3)', `${fyLabel(fyStart)} · ${quarter}`],
      [],
      ['BSR', 'CIN', 'Deposit date', 'Head', 'Quarter', 'Amount', 'Mapped to lines', 'Orphan', 'Section', 'Sub-head'],
      ...challans.map((challan) => {
        const allocation = balance.allocations.find((row) => row.challanId === challan.id);
        return [
          challan.bsr,
          challan.cin,
          challan.depositDate,
          challan.head,
          challan.quarter,
          challan.amount,
          allocation?.allocated ?? 0,
          allocation?.orphan ?? challan.amount,
          challanSectionOf(challan.head),
          challanSubHeadOf(challan.head),
        ];
      }),
      [],
      ['Section', 'Deducted', 'Deposited', 'Attributable', 'Shortfall', 'Excess', 'Interest', 'Late fee', 'State'],
      ...balance.rows.map((row) => [
        row.section,
        row.deducted,
        row.deposited,
        row.attributable,
        row.shortfall,
        row.excess,
        row.depositInterest + row.nonDeductionInterest,
        row.lateFeeAmount,
        row.state,
      ]),
    ];
    downloadText(`nexora-tds-challans-${fyLabel(fyStart)}-${quarter}.csv`, toCsv(table), 'text/csv');
    toast('Challan register CSV downloaded', 'success');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Deposited" value={formatINR(balance.totals.deposited)} note={`${challans.length} challans on file`} />
        <KpiCard label="Attributable" value={formatINR(balance.totals.attributable)} note="After FIFO allocation to deductee lines" />
        <KpiCard
          label="Shortfall"
          value={formatINR(balance.totals.shortfall)}
          note={balance.totals.shortfall ? 'Interest under s.398(3)(a) runs on this' : 'Every deducted rupee is covered'}
        />
        <KpiCard
          label="Interest + late fee"
          value={formatINR(balance.totals.interest + balance.totals.lateFee)}
          note="Recomputed on every view, never stored (SPEC-156)"
        />
      </div>

      {balance.allocations.some((row) => row.allocated === 0) ? (
        <Banner>
          <p className="text-xs">
            {balance.allocations.filter((row) => row.allocated === 0).length} challan(s) map to no deductee line — the classic
            paid-under-the-wrong-section. Fix the head or open a correction before the statement is generated (UI-602 line 2960).
          </p>
        </Banner>
      ) : null}

      <SectionTitle
        action={
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={downloadCsv}>
              <Download className="size-3.5" />
              Register CSV
            </Button>
            <Button size="sm" onClick={() => setOpen(true)}>
              <Plus className="size-3.5" />
              Add challan
            </Button>
          </div>
        }
      >
        Challan-wise balance · {quarter} · {fyLabel(fyStart)}
      </SectionTitle>

      {balance.rows.length ? (
        <Table minWidth={1040}>
          <THead>
            <tr>
              <Th>Section</Th>
              <Th>Head</Th>
              <Th>Deposit due</Th>
              <Th align="right">Deducted</Th>
              <Th align="right">Deposited</Th>
              <Th align="right">Shortfall</Th>
              <Th align="right">Excess</Th>
              <Th align="right">Interest</Th>
              <Th>State</Th>
            </tr>
          </THead>
          <tbody>
            {balance.rows.map((row) => (
              <Tr key={row.key}>
                <Td mono>
                  <p className="text-xs font-medium">{row.section}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">
                    {row.majorHead}/{row.subHead}
                  </p>
                </Td>
                <Td>
                  <p className="text-xs">{row.head}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{row.periodLabel}</p>
                </Td>
                <Td mono>
                  {formatDate(row.dueDate)}
                  {row.daysLate ? (
                    <p className="font-mono text-[9px] text-brand-red">{row.daysLate} days late · ₹200/day capped at tax</p>
                  ) : null}
                </Td>
                <Td mono align="right">{formatINR(row.deducted)}</Td>
                <Td mono align="right">{formatINR(row.deposited)}</Td>
                <Td mono align="right" className={row.shortfall ? 'text-brand-red' : undefined}>
                  {formatINR(row.shortfall)}
                </Td>
                <Td mono align="right">{formatINR(row.excess)}</Td>
                <Td mono align="right">
                  {formatINR(row.depositInterest + row.nonDeductionInterest)}
                  {row.interestMonths ? (
                    <p className="font-mono text-[9px] text-muted-foreground">{row.interestMonths} mo (§30.3 line 2940)</p>
                  ) : null}
                </Td>
                <Td mono>{row.state}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>
          Nothing deducted and nothing deposited in {quarter} of {fyLabel(fyStart)} — the register stays empty until a challan is
          entered.
        </Empty>
      )}

      <SectionTitle>Deposits on file</SectionTitle>
      {challans.length ? (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>BSR</Th>
              <Th>CIN</Th>
              <Th>Deposit</Th>
              <Th>Quarter · period</Th>
              <Th>Head</Th>
              <Th align="right">Amount</Th>
              <Th align="right">Mapped</Th>
            </tr>
          </THead>
          <tbody>
            {challans.map((challan) => {
              const period = challanPeriod(challan);
              const allocated = balance.allocations.find((row) => row.challanId === challan.id)?.allocated ?? 0;
              return (
                <Tr key={challan.id}>
                  <Td mono>{challan.bsr}</Td>
                  <Td mono>{challan.cin}</Td>
                  <Td mono>{formatDate(challan.depositDate)}</Td>
                  <Td mono>
                    {challan.quarter} ·{' '}
                    {period ? `${fyLabel(period.fyStartYear)} ${period.periodLabel}` : 'unmapped quarter'}
                  </Td>
                  <Td>
                    <p className="text-xs">{challan.head}</p>
                    <p className="font-mono text-[9px] text-muted-foreground">
                      {challanMajorHeadOf(challan.head)}/{challanSubHeadOf(challan.head)}
                    </p>
                  </Td>
                  <Td mono align="right">{formatINR(challan.amount)}</Td>
                  <Td mono align="right" className={allocated === 0 ? 'text-brand-red' : undefined}>
                    {formatINR(allocated)}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <Empty>
          Nothing paid yet. An e-Pay Tax receipt lands here; a statement row without a challan cannot be matched (§30.3 line
          2946).
        </Empty>
      )}

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Record a TDS / TCS challan"
        description="The (BSR, date, serial) triple is the join key TRACES reconciles against, so a wrong head puts the deposit on the wrong section."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={save}>
              <Check className="size-3.5" />
              Save challan
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="BSR code" hint="7 digits, from the bank branch master">
              <Input value={draft.bsr} onChange={(event) => setDraft({ ...draft, bsr: event.target.value })} placeholder="0509120" />
            </Field>
            <Field label="Challan serial (CIN)">
              <Input value={draft.cin} onChange={(event) => setDraft({ ...draft, cin: event.target.value })} placeholder="050912000012345" />
            </Field>
            <Field label="Deposit date">
              <Input type="date" value={draft.depositDate} onChange={(event) => setDraft({ ...draft, depositDate: event.target.value })} />
            </Field>
            <Field label="Amount deposited">
              <Input
                type="number"
                min={0}
                value={draft.amount}
                onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
                placeholder="4000"
              />
            </Field>
          </div>
          <Field label="Head of payment" hint="281/00202 for other-than-salary TDS, 00241–00242 for TCS (App. J.4)">
            <Select value={draft.head} onChange={(event) => setDraft({ ...draft, head: event.target.value })}>
              {TDS_SECTIONS.filter((row) => row.selectable).map((row) => (
                <option key={row.key} value={`${row.key} - ${row.subject}`}>
                  {row.key} · {row.subject} ({row.challanHead}/{row.challanSubHead})
                </option>
              ))}
              {CHALLAN_HEADS.flatMap((head) => head.subHeads).map((sub) => (
                <option key={sub.code} value={sub.pays}>
                  {sub.code} · {sub.pays}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Quarter the deposit pays" hint={`${quarterWindow(draft.quarter as QuarterId, draftFy).from} → ${quarterWindow(draft.quarter as QuarterId, draftFy).to}`}>
              <Select value={draft.quarter} onChange={(event) => setDraft({ ...draft, quarter: event.target.value })}>
                {QUARTERS.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry} · {fyLabel(draftFy)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tax Year tag check">
              <p className={cn('text-xs', tagIssue ? 'text-brand-red' : 'text-brand-green')}>
                {tagIssue ??
                  `A deposit on ${draft.depositDate} carries ${periodTag(draft.depositDate).label} ${periodTag(draft.depositDate).value}.`}
              </p>
            </Field>
          </div>
          {validation.errors.length || validation.warnings.length ? (
            <div className="space-y-1 rounded-sm border border-border bg-muted/40 p-3 text-xs">
              {validation.errors.map((error) => (
                <p key={error} className="text-brand-red">
                  {error}
                </p>
              ))}
              {validation.warnings.map((warning) => (
                <p key={warning} className="text-muted-foreground">
                  {warning}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * UI-602 / §30.4 — the statement workbench
 * ------------------------------------------------------------------ */

const FAMILY_TABS: { id: StatementFamily; label: string }[] = [
  { id: 'resident_non_salary', label: '26Q → 140' },
  { id: 'non_resident', label: '27Q → 144' },
  { id: 'tcs', label: '27EQ → 143' },
  { id: 'salary', label: '24Q → 138' },
];

function StatementWorkbench({
  dataset,
  clientId,
  today,
  deductor,
  quarter,
  fyStart,
  needTan,
}: {
  dataset: ErpDataset;
  clientId: string;
  today: ISODate;
  deductor: DeductorIdentity;
  quarter: QuarterId;
  fyStart: number;
  needTan: () => void;
}) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [family, setFamily] = useState<StatementFamily>('resident_non_salary');
  const [token, setToken] = useState('');
  const [correcting, setCorrecting] = useState<{ kind: CorrectionKind; parentToken: string } | null>(null);

  const prepared = useMemo(
    () =>
      prepareQuarterly({
        dataset,
        deductor,
        family,
        quarter,
        fyStartYear: fyStart,
        generatedAt: nowISO(),
        today,
      }),
    [dataset, deductor, family, quarter, fyStart, today],
  );
  const diagnostics = useMemo(
    () =>
      statementDiagnostics({
        dataset,
        family,
        quarter,
        fyStartYear: fyStart,
        deductions: prepared.rows,
        challans: prepared.challans,
        today,
      }),
    [dataset, family, quarter, fyStart, prepared, today],
  );
  const errors = diagnostics.filter((row) => row.severity === 'error');
  const warnings = diagnostics.filter((row) => row.severity === 'warning');
  const headers = ANNEXURE_HEADERS[family];
  const preview = prepared.annexure.slice(0, 25);
  const filed = readFiledStatements(dataset).filter(
    (record) => record.family === family && record.quarter === quarter && record.fyStartYear === fyStart,
  );

  const build = (): TdsFormArtifact | null => {
    if (!deductor.tan.trim() || !isValidTan(deductor.tan)) {
      toast('Capture a valid TAN before generating a statement', 'error');
      needTan();
      return null;
    }
    if (errors.length) {
      toast(`${errors.length} pre-validation error(s) — the FVU would be rejected`, 'error');
      return null;
    }
    const artifact = buildStatementSafely({ dataset, deductor, family, quarter, fyStartYear: fyStart, today });
    if (!artifact.ok) {
      toast(artifact.issues.filter((issue) => issue.severity === 'error')[0]?.message ?? 'The artefact failed its own checks', 'error');
    }
    return artifact;
  };

  const download = (kind: 'json' | 'csv') => {
    const artifact = build();
    if (!artifact) return;
    if (kind === 'json') {
      downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
      toast(`${artifact.form} FVU JSON downloaded`, 'success');
    } else {
      downloadText(artifact.fileName.replace(/\.json$/, '.csv'), artifact.csv, 'text/csv');
      toast(`${artifact.form} annexure CSV downloaded`, 'success');
    }
  };

  const markFiled = () => {
    const artifact = build();
    if (!artifact || !artifact.ok) return;
    const stamp = token.trim() || `DEMO-${artifact.control.checksum.toUpperCase()}`;
    dispatch({
      type: 'dataset/patch',
      clientId,
      patch: {},
      ...complianceEvent(
        'tds/statement-filed',
        statementFilingRecord(artifact, {
          token: stamp,
          quarter,
          fyStartYear: fyStart,
          filedAt: nowISO(),
          verified: true,
        }),
      ),
    });
    setToken('');
    toast(`Statement recorded against token ${stamp}`, 'success');
  };

  const downloadCorrection = () => {
    if (!correcting) return;
    if (!correcting.parentToken.trim()) {
      toast('A correction must carry the token number of the statement it fixes (§30.4 line 2971)', 'error');
      return;
    }
    const artifact = buildCorrection({
      dataset,
      deductor,
      family,
      quarter,
      fyStartYear: fyStart,
      generatedAt: nowISO(),
      today,
      kind: correcting.kind,
      parentToken: correcting.parentToken.trim(),
      token: correcting.parentToken.trim(),
    });
    if (!artifact.ok) {
      toast(artifact.issues.filter((issue) => issue.severity === 'error')[0]?.message ?? 'Correction blocked', 'error');
      return;
    }
    downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
    downloadText(artifact.fileName.replace(/\.json$/, '.csv'), artifact.csv, 'text/csv');
    dispatch({
      type: 'dataset/patch',
      clientId,
      patch: {},
      ...complianceEvent('tds/correction-filed', {
        kind: correcting.kind,
        parent_token: correcting.parentToken.trim(),
        form: artifact.form,
        checksum: artifact.control.checksum,
        at: nowISO(),
      }),
    });
    toast(`${correcting.kind} correction file downloaded and logged`, 'success');
    setCorrecting(null);
  };

  return (
    <div className="space-y-4">
      <SegmentedControl
        ariaLabel="Statement family"
        value={family}
        onChange={(value) => setFamily(value as StatementFamily)}
        items={FAMILY_TABS.map((entry) => ({ id: entry.id, label: entry.label }))}
      />

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Form for this period" value={prepared.form} note={`${prepared.formLegacy} before 1 Apr 2026 · §30.1 line 2898`} />
        <KpiCard label="Detail records" value={String(prepared.rows.length)} note={`${prepared.challans.length} challan(s) in the quarter`} />
        <KpiCard
          label="Tax deducted / deposited"
          value={`${formatINR(prepared.annexure.reduce((sum, row) => sum + Number(row.tax_deducted), 0))}`}
          note={`Deposited ${formatINR(prepared.balance.totals.attributable)}`}
        />
        <KpiCard label="Statement due" value={formatDate(prepared.dueDate)} note={prepared.periodLabel} />
      </div>

      {family === 'salary' && !prepared.rows.length ? (
        <Banner>
          <p className="text-xs">
            24Q / 138 is built from the payroll run, not from vouchers — Part A and Part B come from §31. Run payroll for{' '}
            {quarter} first; the salary annexure stays empty until it does.
          </p>
        </Banner>
      ) : null}

      {errors.length ? (
        <Banner tone="red">
          <p className="font-medium">Pre-validation blocks this file ({errors.length} error{errors.length > 1 ? 's' : ''})</p>
          {errors.map((issue) => (
            <p key={issue.code} className="text-xs">
              {issue.message}
            </p>
          ))}
        </Banner>
      ) : null}
      {warnings.length ? (
        <Banner>
          {warnings.map((issue) => (
            <p key={issue.code} className="text-xs">
              {issue.message}
            </p>
          ))}
        </Banner>
      ) : null}

      <SectionTitle
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => download('csv')}>
              <Download className="size-3.5" />
              Annexure CSV
            </Button>
            <Button variant="secondary" size="sm" onClick={() => download('json')}>
              <FileJson className="size-3.5" />
              FVU JSON
            </Button>
            <Button size="sm" onClick={markFiled} disabled={!!errors.length}>
              <FileCheck2 className="size-3.5" />
              Record filing
            </Button>
          </div>
        }
      >
        {FAMILY_FORMS[family].label} · {quarter} {fyLabel(fyStart)}
      </SectionTitle>

      <div className="grid gap-3 lg:grid-cols-3">
        <Field label="Portal token / PRL number" hint="Stored with the filing so a correction can cite it (§30.4 line 2971)">
          <Input value={token} onChange={(event) => setToken(event.target.value)} placeholder="e.g. 140226001234A" />
        </Field>
        <div className="lg:col-span-2">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Control totals</p>
          <p className="mt-1 font-mono text-xs">
            gross {prepared.rows.length ? formatINR(prepared.annexure.reduce((sum, row) => sum + Number(row.gross_amount), 0)) : '0.00'} ·{' '}
            challans {prepared.challans.length} · checksum {prepared.rows.length ? 'built on export' : '—'} · schema{' '}
            {TDS_SCHEMA_VERSION} · master {TDS_MASTER_VERSION}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(['C1', 'C2', 'C3'] as CorrectionKind[]).map((kind) => (
              <Button
                key={kind}
                variant="secondary"
                size="sm"
                onClick={() => {
                  setCorrecting({ kind, parentToken: filed[0]?.token ?? '' });
                  setToken('');
                }}
              >
                <Upload className="size-3.5" />
                {kind} correction
              </Button>
            ))}
          </div>
        </div>
      </div>

      {preview.length ? (
        <Table minWidth={1100}>
          <THead>
            <tr>
              {headers.slice(0, 9).map((header) => (
                <Th key={header}>{String(header).replace(/_/g, ' ')}</Th>
              ))}
            </tr>
          </THead>
          <tbody>
            {preview.map((row, index) => (
              <Tr key={`${row.book_id}-${index}`}>
                {headers.slice(0, 9).map((header) => (
                  <Td key={header} mono className="whitespace-nowrap text-[11px]">
                    {String((row as unknown as Record<string, string | number>)[header] ?? '—')}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>No annexure rows for this family and quarter — there is nothing to file.</Empty>
      )}
      {prepared.annexure.length > preview.length ? (
        <p className="text-xs text-muted-foreground">
          Showing {preview.length} of {prepared.annexure.length} rows; the export always carries all of them.
        </p>
      ) : null}

      <SectionTitle>Filed statements</SectionTitle>
      {readFiledStatements(dataset).length ? (
        <Table minWidth={980}>
          <THead>
            <tr>
              <Th>Token</Th>
              <Th>Form</Th>
              <Th>Period</Th>
              <Th align="right">Records</Th>
              <Th align="right">Tax deducted</Th>
              <Th align="right">Deposited</Th>
              <Th>Checksum</Th>
              <Th>Filed at</Th>
            </tr>
          </THead>
          <tbody>
            {readFiledStatements(dataset)
              .slice()
              .reverse()
              .map((record) => (
                <Tr key={`${record.token}-${record.checksum}`}>
                  <Td mono>{record.token}</Td>
                  <Td mono>{record.form}</Td>
                  <Td mono>
                    {record.quarter} · {fyLabel(record.fyStartYear)}
                  </Td>
                  <Td mono align="right">{record.detailRecords}</Td>
                  <Td mono align="right">{formatINR(record.taxDeducted)}</Td>
                  <Td mono align="right">{formatINR(record.taxDeposited)}</Td>
                  <Td mono>{record.checksum}</Td>
                  <Td mono>{formatDate(record.filedAt.slice(0, 10))}</Td>
                </Tr>
              ))}
          </tbody>
        </Table>
      ) : (
        <Empty>Nothing recorded yet. A certificate cannot be issued against an unfiled quarter (TC-346).</Empty>
      )}

      <Dialog
        open={!!correcting}
        onClose={() => setCorrecting(null)}
        title={`${correcting?.kind ?? ''} correction statement`}
        description="C1 touches challans only, C2 the minor deductee fields, C3 anything including new rows. All three inherit the parent challan pool."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCorrecting(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={downloadCorrection}>
              <Download className="size-3.5" />
              Build correction
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Token number of the statement being corrected" hint="Mandatory — a correction without a parent token is refused (§30.4 line 2971)">
            <Input
              value={correcting?.parentToken ?? ''}
              onChange={(event) => setCorrecting((current) => (current ? { ...current, parentToken: event.target.value } : current))}
            />
          </Field>
          {readFiledStatements(dataset).length ? (
            <Field label="Recent tokens">
              <Select
                value=""
                onChange={(event) =>
                  setCorrecting((current) => (current ? { ...current, parentToken: event.target.value } : current))
                }
              >
                <option value="">Pick a filed statement…</option>
                {readFiledStatements(dataset).map((record) => (
                  <option key={`${record.token}-${record.checksum}`} value={record.token}>
                    {record.token} · {record.form} · {record.quarter} {fyLabel(record.fyStartYear)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Scope for {correcting?.kind}: {CORRECTION_SCOPE[correcting?.kind ?? 'C1']}
          </p>
        </div>
      </Dialog>
    </div>
  );
}

/** buildStatement dispatches by family; salary without payroll rows still returns a nil-safe artefact. */
function buildStatementSafely(input: {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  family: StatementFamily;
  quarter: QuarterId;
  fyStartYear: number;
  today: ISODate;
}): TdsFormArtifact {
  return buildStatement({ ...input, generatedAt: nowISO() });
}

/* ------------------------------------------------------------------ *
 * §30.1 line 2905 — the challan-cum-statement (Form 141)
 * ------------------------------------------------------------------ */

function Form141Panel({
  dataset,
  today,
  deductor,
  fyStart,
}: {
  dataset: ErpDataset;
  today: ISODate;
  deductor: DeductorIdentity;
  fyStart: number;
}) {
  const { toast } = useToast();
  const [nature, setNature] = useState<'property' | 'rent' | 'jda' | 'vda' | 'all'>('all');
  const artifact = useMemo(
    () =>
      buildForm141({
        dataset,
        deductor,
        fyStartYear: fyStart,
        generatedAt: nowISO(),
        today,
        nature: nature === 'all' ? undefined : nature,
      }),
    [dataset, deductor, fyStart, today, nature],
  );
  const records = (artifact.json.transactions ?? []) as {
    transaction_id: string;
    nature: string;
    legacy_form: string;
    section: string;
    section_2025: string;
    date: ISODate;
    buyer_name: string;
    seller_name: string;
    seller_pan: string;
    consideration: string;
    rate: number;
    tax_deducted: string;
    deposit_due: ISODate;
    days_late: number;
    challan_cin: string;
    statement_due: ISODate;
  }[];
  const late = records.filter((record) => record.days_late > 0);

  return (
    <div className="space-y-4">
      <SegmentedControl
        ariaLabel="Form 141 nature"
        value={nature}
        onChange={(value) => setNature(value as typeof nature)}
        items={[
          { id: 'all', label: 'All natures', count: records.length },
          ...FORM_141_NATURES.map((entry) => ({ id: entry.nature, label: `${entry.section} · ${entry.legacy}` })),
        ]}
      />

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Transactions" value={String(records.length)} note="One 141 per property, rent, JDA or VDA event" />
        <KpiCard label="Tax in the statement" value={formatINR(artifact.control.taxDeducted)} note={`Deposited ${formatINR(artifact.control.taxDeposited)}`} />
        <KpiCard label="Statement due" value={formatDate(`${fyStart + 1}-04-30`)} note="Annual sweep after the monthly deposits" />
        <KpiCard
          label="Past the 30-day clock"
          value={String(late.length)}
          note={late.length ? 'Interest runs from the deduction, not the 7th' : 'Every deposit landed inside 30 days'}
        />
      </div>

      {late.length ? (
        <Banner>
          <p className="text-xs">
            {late
              .slice(0, 3)
              .map((record) => `${record.transaction_id} · ${record.days_late}d past ${record.deposit_due}`)
              .join(' · ')}
            {late.length > 3 ? ` · +${late.length - 3} more` : ''}. Form 141 is monthly — within 30 days of the month-end in which
            the deduction happened, never the quarterly cycle (§30.1 line 2905).
          </p>
        </Banner>
      ) : null}

      <SectionTitle
        action={
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                downloadText(artifact.fileName.replace(/\.json$/, '.csv'), artifact.csv, 'text/csv');
                toast('Form 141 transaction CSV downloaded', 'success');
              }}
            >
              <Download className="size-3.5" />
              Transactions CSV
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (!artifact.ok) {
                  toast(artifact.issues.filter((issue) => issue.severity === 'error')[0]?.message ?? 'Form 141 blocked', 'error');
                  return;
                }
                downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
                toast('Form 141 downloaded', 'success');
              }}
            >
              <FileJson className="size-3.5" />
              Form 141
            </Button>
          </div>
        }
      >
        Challan-cum-statement · {fyLabel(fyStart)}
      </SectionTitle>

      {records.length ? (
        <Table minWidth={1120}>
          <THead>
            <tr>
              <Th>Transaction</Th>
              <Th>Nature</Th>
              <Th>Date</Th>
              <Th>Seller</Th>
              <Th align="right">Consideration</Th>
              <Th align="right">Rate</Th>
              <Th align="right">Tax</Th>
              <Th>Deposit due</Th>
              <Th>Challan</Th>
            </tr>
          </THead>
          <tbody>
            {records.map((record) => (
              <Tr key={record.transaction_id}>
                <Td mono>
                  <p className="text-xs">{record.transaction_id}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">
                    {record.section} → {record.section_2025} · {record.legacy_form}
                  </p>
                </Td>
                <Td>{record.nature}</Td>
                <Td mono>{formatDate(record.date)}</Td>
                <Td>
                  <p className="text-xs">{record.seller_name}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{record.seller_pan || 'PAN missing'}</p>
                </Td>
                <Td mono align="right">{formatINR(Number(record.consideration))}</Td>
                <Td mono align="right">{record.rate}%</Td>
                <Td mono align="right">{formatINR(Number(record.tax_deducted))}</Td>
                <Td mono>
                  {formatDate(record.deposit_due)}
                  {record.days_late ? <p className="font-mono text-[9px] text-brand-red">+{record.days_late}d</p> : null}
                </Td>
                <Td mono>{record.challan_cin || 'pending'}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>
          No 194-IA / 194-IB / 194-IC / 194-ID transaction is in the books for {fyLabel(fyStart)}. These four natures share one
          form and one monthly clock (App. J.2 lines 4949-4951).
        </Empty>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * §30.5 — TRACES read-back
 * ------------------------------------------------------------------ */

const DISPOSITION_TONE: Record<string, string> = {
  matched: 'text-brand-green',
  challan_mismatch: 'text-brand-red',
  tds_mismatch: 'text-brand-red',
  invalid_pan: 'text-brand-amber',
  orphan_challan: 'text-brand-amber',
  unmatched: 'text-brand-amber',
  high_value: 'text-brand-amber',
  format_rejected: 'text-brand-red',
  department_only: 'text-brand-red',
};

function TracesPanel({ dataset, clientId }: { dataset: ErpDataset; clientId: string }) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [paste, setPaste] = useState('');
  const [note, setNote] = useState('');
  const parsed = useMemo(() => (paste.trim() ? parseTracesCsv(paste) : null), [paste]);
  const recon = useMemo(() => matchDeductees(dataset, parsed?.rows ?? []), [dataset, parsed]);
  const imported = readComplianceEvents<{ rows: number; kinds: string[]; exceptions: unknown[]; note: string }>(
    dataset,
    'tds/traces-import',
  );

  const exceptions = recon.challans.filter((row) => row.disposition !== 'matched');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        {(['matched', 'challan_mismatch', 'tds_mismatch', 'department_only'] as const).map((key) => (
          <KpiCard key={key} label={key.replace(/_/g, ' ')} value={String(recon.summary[key] ?? 0)} note={DISPOSITION_TONE[key] ? '' : ''} />
        ))}
      </div>

      <SectionTitle
        action={
          imported.length ? (
            <span className="font-mono text-[10px] text-muted-foreground">
              {imported.length} import{imported.length > 1 ? 's' : ''} logged · latest {imported[imported.length - 1].rows} rows
            </span>
          ) : null
        }
      >
        Import the TRACES statement
      </SectionTitle>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Field
            label="Challan-wise / deductee-wise CSV"
            hint="Paste the download from traces.in — the (BSR, date, serial) triple is the join key (§30.3 line 2944)"
          >
            <textarea
              value={paste}
              onChange={(event) => setPaste(event.target.value)}
              rows={7}
              spellCheck={false}
              placeholder={'kind,ref,cin,deposit_date,section,amount\nchallan,,090123401000125030701,2025-05-07,194C,24000'}
              className={cn(inputClasses('mt-1'), 'font-mono text-[11px] leading-relaxed')}
            />
          </Field>
        </div>
        <div className="space-y-3">
          <Field label="Reconciliation note" hint="Who resolved the exceptions — R-122 wants an owner, not a warning">
            <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Reviewed with the bank branch" />
          </Field>
          <Button
            className="w-full"
            disabled={!parsed || !!parsed.errors.length}
            onClick={() => {
              if (!parsed) return;
              dispatch({
                type: 'dataset/patch',
                clientId,
                patch: {},
                ...tracesImportEvent({ rows: parsed.rows, challans: recon.challans, note: note.trim() || 'Imported from TRACES' }),
              });
              toast(`${parsed.rows.length} TRACES row(s) reconciled and logged`, 'success');
              setPaste('');
              setNote('');
            }}
          >
            <Upload className="size-3.5" />
            Save reconciliation
          </Button>
          {parsed?.errors.length ? (
            <p className="text-[11px] text-brand-red">
              {parsed.errors.map((error) => (
                <span key={error}>{error} </span>
              ))}
            </p>
          ) : null}
          {recon.journalDrafts.length ? (
            <Banner tone="amber">
              {recon.journalDrafts.map((draft) => (
                <p key={draft.reason} className="text-xs">
                  Draft journal · {draft.reason} · {formatINR(draft.amount)} → {draft.ledger}
                </p>
              ))}
            </Banner>
          ) : null}
        </div>
      </div>

      <SectionTitle>Challan exceptions</SectionTitle>
      {exceptions.length ? (
        <Table minWidth={1040}>
          <THead>
            <tr>
              <Th>CIN</Th>
              <Th>Deposit</Th>
              <Th>Head</Th>
              <Th>Quarter</Th>
              <Th align="right">Booked</Th>
              <Th align="right">Department</Th>
              <Th align="right">Mapped</Th>
              <Th>State</Th>
              <Th>Finding</Th>
            </tr>
          </THead>
          <tbody>
            {exceptions.map((row) => (
              <Tr key={row.challanId}>
                <Td mono>{row.cin}</Td>
                <Td mono>{formatDate(row.depositDate)}</Td>
                <Td mono>{row.head}</Td>
                <Td mono>{row.quarter}</Td>
                <Td mono align="right">{formatINR(row.amount)}</Td>
                <Td mono align="right">{row.departmentAmount === null ? '—' : formatINR(row.departmentAmount)}</Td>
                <Td mono align="right">{formatINR(row.mapped)}</Td>
                <Td mono>{row.state}</Td>
                <Td>
                  <p className={cn('font-mono text-[10px] uppercase', DISPOSITION_TONE[row.disposition])}>{row.disposition.replace(/_/g, ' ')}</p>
                  <p className="text-[11px] text-muted-foreground">{row.note}</p>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>
          {parsed
            ? 'Every challan in the paste agrees with the books — nothing to escalate.'
            : 'Paste a TRACES export to reconcile. Without it the engine only checks our own challans against the deductions.'}
        </Empty>
      )}

      <SectionTitle>Deductee positions</SectionTitle>
      {recon.deductees.length ? (
        <Table minWidth={980}>
          <THead>
            <tr>
              <Th>Voucher</Th>
              <Th>Deductee</Th>
              <Th>PAN</Th>
              <Th>Section</Th>
              <Th>Quarter</Th>
              <Th align="right">Gross</Th>
              <Th align="right">TDS</Th>
              <Th align="right">Deposited</Th>
              <Th>Finding</Th>
            </tr>
          </THead>
          <tbody>
            {recon.deductees.slice(0, 40).map((row) => (
              <Tr key={row.id}>
                <Td mono>{row.voucherNumber}</Td>
                <Td>{row.partyName}</Td>
                <Td mono>
                  {row.pan ?? '—'}
                  <p className="font-mono text-[9px] text-muted-foreground">{row.panStatus}</p>
                </Td>
                <Td mono>{row.section}</Td>
                <Td mono>{row.quarter}</Td>
                <Td mono align="right">{formatINR(row.gross)}</Td>
                <Td mono align="right">{formatINR(row.tax)}</Td>
                <Td mono align="right">{formatINR(row.deposited)}</Td>
                <Td>
                  <p className={cn('font-mono text-[10px] uppercase', DISPOSITION_TONE[row.disposition])}>
                    {row.disposition.replace(/_/g, ' ')}
                  </p>
                  <p className="text-[11px] text-muted-foreground">{row.note}</p>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>No deductee rows to reconcile for this dataset.</Empty>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * §30.1 lines 2907-2909 — certificates to deductees
 * ------------------------------------------------------------------ */

const CERT_FAMILIES: { id: 'salary' | 'non_salary' | 'tcs'; label: string }[] = [
  { id: 'non_salary', label: '16A → 131' },
  { id: 'salary', label: '16 → 130' },
  { id: 'tcs', label: '27D → 133' },
];

function CertificatePanel({
  dataset,
  today,
  deductor,
  quarter,
  fyStart,
}: {
  dataset: ErpDataset;
  today: ISODate;
  deductor: DeductorIdentity;
  quarter: QuarterId;
  fyStart: number;
}) {
  const { toast } = useToast();
  const [family, setFamily] = useState<'salary' | 'non_salary' | 'tcs'>('non_salary');
  const [pan, setPan] = useState('');
  const statementFamily: StatementFamily =
    family === 'salary' ? 'salary' : family === 'tcs' ? 'tcs' : 'resident_non_salary';
  const records = readFiledStatements(dataset).filter(
    (record) => record.family === statementFamily && record.quarter === quarter && record.fyStartYear === fyStart,
  );
  const recipients = records.flatMap((record) => record.recipients);
  const chosen = recipients.find((entry) => entry.pan === pan.trim().toUpperCase()) ?? recipients[0] ?? null;
  const timing = certificateTiming({ family, periodEnd: quarterWindow(quarter, fyStart).to });
  const window = quarterWindow(quarter, fyStart);
  const due = statementDueDate({
    form: familyForm(statementFamily, window.to).form,
    quarter,
    fyStartYear: fyStart,
    actVersion: window.to >= '2026-04-01' ? '2025' : '1961',
  });
  const issueBy = window.to >= '2026-04-01' ? `${fyStart + 1}-06-15` : (() => {
    const d = new Date(`${due}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 15);
    return d.toISOString().slice(0, 10);
  })();
  const late = issueBy < today;

  const issue = () => {
    if (!chosen) {
      toast('Pick a deductee from a filed statement first', 'error');
      return;
    }
    const artifact = buildCertificate({
      dataset,
      deductor,
      family,
      quarter,
      fyStartYear: fyStart,
      generatedAt: nowISO(),
      pan: chosen.pan,
      name: chosen.name,
    });
    if (!artifact.ok) {
      toast(artifact.issues.filter((entry) => entry.severity === 'error')[0]?.message ?? 'Certificate blocked', 'error');
      return;
    }
    downloadText(artifact.fileName.replace(/\.json$/, '.csv'), artifact.csv, 'text/csv');
    downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
    toast(`Form ${artifact.form} for ${chosen.name} downloaded`, 'success');
  };

  return (
    <div className="space-y-4">
      <SegmentedControl
        ariaLabel="Certificate family"
        value={family}
        onChange={(value) => {
          setFamily(value as 'salary' | 'non_salary' | 'tcs');
          setPan('');
        }}
        items={CERT_FAMILIES.map((entry) => ({ id: entry.id, label: entry.label }))}
      />

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Certificate for this period" value={timing.kind} note={`${timing.pair.legacy} before 1 Apr 2026 · ${timing.pair.sourceRef}`} />
        <KpiCard label="Issue by" value={formatDate(issueBy)} note={timing.pair.timing} />
        <KpiCard label="Filed statements" value={String(records.length)} note={`${recipients.length} deductee(s) reachable`} />
        <KpiCard label="Deductees past due" value={late ? String(recipients.length) : '0'} note={late ? 'Interest under 203 runs with the certificate' : 'Within the 15-day window'} />
      </div>

      <Banner>
        <p className="text-xs">
          {CERTIFICATE_PAIRS.map((pair) => `${pair.kind === 'salary' ? 'Form 16 → 130' : pair.kind === 'non_salary' ? 'Form 16A → 131' : 'Form 27D → 133'}: ${pair.timing} (${pair.sourceRef})`).join(' · ')}
        </p>
      </Banner>

      <SectionTitle
        action={
          <Button size="sm" onClick={issue} disabled={!chosen}>
            <Stamp className="size-3.5" />
            Issue certificate
          </Button>
        }
      >
        Deductees from the filed statement
      </SectionTitle>

      {recipients.length ? (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>PAN</Th>
              <Th>Deductee</Th>
              <Th align="right">Gross</Th>
              <Th align="right">TDS / TCS</Th>
              <Th align="right">Deposited</Th>
              <Th>Books</Th>
              <Th>Issue</Th>
            </tr>
          </THead>
          <tbody>
            {recipients.map((entry) => (
              <Tr key={entry.pan}>
                <Td mono>{entry.pan}</Td>
                <Td>{entry.name}</Td>
                <Td mono align="right">{formatINR(entry.gross)}</Td>
                <Td mono align="right">{formatINR(entry.tax)}</Td>
                <Td mono align="right">{formatINR(entry.deposit)}</Td>
                <Td mono>{entry.book_ids.length}</Td>
                <Td>
                  <Button variant="link" size="sm" onClick={() => setPan(entry.pan)}>
                    {chosen?.pan === entry.pan ? 'Selected' : 'Select'}
                  </Button>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>
          {records.length
            ? 'The filed record carries no deductee rows — re-generate the statement after the annexure is populated.'
            : `No ${family} statement is on file for ${quarter} ${fyLabel(fyStart)}. A certificate cannot be issued against an unfiled quarter, and the numbers must come from what was actually filed (TC-346 / §30.1 line 2908).`}
        </Empty>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * §30.6 — foreign remittance, 15CA / 15CB
 * ------------------------------------------------------------------ */

const NATURES_195 = ['Technical services', 'Fees for services', 'Royalty', 'Interest', 'Commission', 'Software licence', 'Rendering of services'];

function ForeignPanel({
  dataset,
  clientId,
  today,
  deductor,
}: {
  dataset: ErpDataset;
  clientId: string;
  today: ISODate;
  deductor: DeductorIdentity;
}) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Partial<RemittanceRecord>>({
    date: today,
    currency: 'USD',
    partyCountry: 'United States',
    natureOfPayment: NATURES_195[0],
    chargeable: true,
    fullyTaxable: false,
    loanOrForeignCurrency: false,
    fyAggregate: 0,
  });
  const [cb, setCb] = useState<Partial<FifteenCbCertificate>>({});

  const saved = readComplianceEvents<RemittanceRecord>(dataset, 'tds/remittance');
  const byId = new Map<string, RemittanceRecord>();
  for (const record of saved) byId.set(record.id, record);
  const remittances = Array.from(byId.values()).sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? 1 : -1));

  const record: RemittanceRecord = {
    id: draft.id ?? 'draft',
    date: (draft.date ?? today) as ISODate,
    partyName: draft.partyName ?? '',
    partyCountry: draft.partyCountry ?? '',
    partyPan: draft.partyPan?.trim().toUpperCase() || null,
    natureOfPayment: draft.natureOfPayment ?? '',
    currency: draft.currency ?? 'USD',
    amountForeign: Number(draft.amountForeign ?? 0),
    rupeeValue: Number(draft.rupeeValue ?? 0),
    chargeable: !!draft.chargeable,
    fullyTaxable: !!draft.fullyTaxable,
    loanOrForeignCurrency: !!draft.loanOrForeignCurrency,
    fyAggregate: Number(draft.fyAggregate ?? 0),
    section: draft.section ?? null,
    treatyRate: draft.treatyRate ?? null,
    taxAmount: Number(draft.taxAmount ?? 0),
    challanCin: draft.challanCin || null,
    fifteenCB: cb.number ? ({ number: cb.number, caName: cb.caName ?? '', caFirm: cb.caFirm ?? '', membership: cb.membership ?? '', issuedOn: (cb.issuedOn ?? today) as ISODate, dtaaArticle: cb.dtaaArticle } as FifteenCbCertificate) : null,
    srn: draft.srn || null,
    ackDate: draft.ackDate || null,
  };
  const decision = determine15CAPart(record);
  const release = canReleaseFunds(record);

  const persist = (patch: Partial<RemittanceRecord>) => {
    const id = record.id === 'draft' ? `rem-${Date.now().toString(36)}` : record.id;
    const next: RemittanceRecord = { ...record, ...patch, id };
    dispatch({ type: 'dataset/patch', clientId, patch: {}, ...complianceEvent('tds/remittance', next) });
    setDraft(next);
    return next;
  };

  const download15CA = () => {
    if (!record.partyName || !record.rupeeValue) {
      toast('A remittance needs a beneficiary and a rupee value before 15CA', 'error');
      return;
    }
    const savedRecord = persist({});
    const artifact = build15CA({ dataset, deductor, generatedAt: nowISO(), today, remittance: savedRecord });
    if (!artifact.ok) {
      toast(artifact.issues.filter((issue) => issue.severity === 'error')[0]?.message ?? 'Form 15CA blocked', 'error');
      return;
    }
    downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
    toast(`Form 15CA Part ${decision.part} downloaded · remittance saved`, 'success');
  };

  const download15CB = () => {
    if (!cb.membership) {
      toast('Form 15CB is not signable without the CA membership number (§30.6)', 'error');
      return;
    }
    const savedRecord = persist({});
    const artifact = build15CB({
      dataset,
      deductor,
      generatedAt: nowISO(),
      remittance: savedRecord,
      certificate: {
        number: cb.number ?? `CB-${savedRecord.id}`,
        caName: cb.caName ?? '',
        caFirm: cb.caFirm ?? '',
        membership: cb.membership,
        issuedOn: (cb.issuedOn ?? today) as ISODate,
        dtaaArticle: cb.dtaaArticle,
      },
    });
    downloadText(artifact.fileName, JSON.stringify(artifact.json, null, 2), 'application/json');
    toast('Form 15CB downloaded — the CA signs and uploads it on the portal', 'success');
  };

  const ack = () => {
    const srn = window0(`SRN-${Date.now().toString(36).toUpperCase()}`, 'Record the portal SRN / acknowledgement number');
    if (!srn) return;
    persist({ srn, ackDate: today });
    dispatch({
      type: 'dataset/patch',
      clientId,
      patch: {},
      ...complianceEvent('tds/15ca-ack', { srn, party: record.partyName, date: today, part: decision.part }),
    });
    toast(`SRN ${srn} captured — funds can be released`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="15CA part" value={decision.part} note={decision.reason} />
        <KpiCard label="15CB required" value={decision.requires15CB ? 'Yes' : 'No'} note={`Rule 37BB floor ${formatINR(RULE_37BB_LIMIT)} · valid ${FIFTEEN_CB_VALID_DAYS} days`} />
        <KpiCard label="Funds release" value={release.ok ? 'Allowed' : 'Hold'} note={release.reason} />
        <KpiCard label="Remittances logged" value={String(remittances.length)} note="s.203(1) acknowledgements are stored with the books" />
      </div>

      <SectionTitle>New remittance to a non-resident</SectionTitle>
      <div className="grid gap-3 lg:grid-cols-4">
        <Field label="Date">
          <Input type="date" value={record.date} onChange={(event) => setDraft({ ...draft, date: event.target.value as ISODate })} />
        </Field>
        <Field label="Beneficiary">
          <Input value={draft.partyName ?? ''} onChange={(event) => setDraft({ ...draft, partyName: event.target.value })} placeholder="Oracle Corp" />
        </Field>
        <Field label="Country">
          <Input value={record.partyCountry} onChange={(event) => setDraft({ ...draft, partyCountry: event.target.value })} />
        </Field>
        <Field label="PAN / tax ID" hint="A non-resident with no Indian PAN still needs the country TIN on 15CA">
          <Input value={draft.partyPan ?? ''} onChange={(event) => setDraft({ ...draft, partyPan: event.target.value })} />
        </Field>
        <Field label="Nature of payment">
          <Select value={record.natureOfPayment} onChange={(event) => setDraft({ ...draft, natureOfPayment: event.target.value })}>
            {NATURES_195.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Currency">
          <Input value={record.currency} onChange={(event) => setDraft({ ...draft, currency: event.target.value })} />
        </Field>
        <Field label="Foreign amount">
          <Input type="number" value={record.amountForeign || ''} onChange={(event) => setDraft({ ...draft, amountForeign: Number(event.target.value) })} />
        </Field>
        <Field label="Rupee value">
          <Input type="number" value={record.rupeeValue || ''} onChange={(event) => setDraft({ ...draft, rupeeValue: Number(event.target.value) })} />
        </Field>
        <Field label="Charging section" hint="195, or 393 for a payment dated on/after 1 Apr 2026 (App. J.1 line 4922)">
          <Input value={draft.section ?? ''} onChange={(event) => setDraft({ ...draft, section: event.target.value })} placeholder="195" />
        </Field>
        <Field label="TDS / WHT amount">
          <Input type="number" value={record.taxAmount || ''} onChange={(event) => setDraft({ ...draft, taxAmount: Number(event.target.value) })} />
        </Field>
        <Field label="Linked challan CIN">
          <Input value={draft.challanCin ?? ''} onChange={(event) => setDraft({ ...draft, challanCin: event.target.value })} />
        </Field>
        <Field label="Earlier remittances this FY" hint="Drives the Rule 37BB aggregate test">
          <Input type="number" value={record.fyAggregate || ''} onChange={(event) => setDraft({ ...draft, fyAggregate: Number(event.target.value) })} />
        </Field>
      </div>

      <div className="flex flex-wrap gap-4">
        {([
          ['chargeable', 'Specified u/s 195 / 393'],
          ['fullyTaxable', 'Taxable in India in full'],
          ['loanOrForeignCurrency', 'Loan or foreign-currency account'],
        ] as const).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={!!draft[key]}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })}
              className="size-3.5 accent-brand"
            />
            {label}
          </label>
        ))}
      </div>

      <SectionTitle>Form 15CB (CA certificate)</SectionTitle>
      <div className="grid gap-3 lg:grid-cols-4">
        <Field label="Certificate number">
          <Input value={cb.number ?? ''} onChange={(event) => setCb({ ...cb, number: event.target.value })} placeholder="15CB/2026-27/014" />
        </Field>
        <Field label="CA name">
          <Input value={cb.caName ?? ''} onChange={(event) => setCb({ ...cb, caName: event.target.value })} />
        </Field>
        <Field label="Firm">
          <Input value={cb.caFirm ?? ''} onChange={(event) => setCb({ ...cb, caFirm: event.target.value })} />
        </Field>
        <Field label="ICAI membership no." hint="Without it 15CB is not signable">
          <Input value={cb.membership ?? ''} onChange={(event) => setCb({ ...cb, membership: event.target.value })} />
        </Field>
        <Field label="Issued on" hint={`Valid ${FIFTEEN_CB_VALID_DAYS} days for the remittance`}>
          <Input type="date" value={cb.issuedOn ?? ''} onChange={(event) => setCb({ ...cb, issuedOn: event.target.value as ISODate })} />
        </Field>
        <Field label="DTAA article">
          <Input value={cb.dtaaArticle ?? ''} onChange={(event) => setCb({ ...cb, dtaaArticle: event.target.value })} placeholder="Article 12" />
        </Field>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={download15CA}>
          <FileJson className="size-3.5" />
          Generate 15CA
        </Button>
        <Button variant="secondary" size="sm" onClick={download15CB}>
          <Stamp className="size-3.5" />
          Draft 15CB
        </Button>
        <Button variant="secondary" size="sm" onClick={ack} disabled={!record.partyName}>
          <Banknote className="size-3.5" />
          Capture SRN
        </Button>
        <span
          className={cn(
            'self-center text-xs',
            release.ok ? 'text-brand-green' : 'text-brand-amber',
          )}
        >
          {release.reason}
        </span>
      </div>

      <SectionTitle>Remittance register</SectionTitle>
      {remittances.length ? (
        <Table minWidth={1080}>
          <THead>
            <tr>
              <Th>Date</Th>
              <Th>Beneficiary</Th>
              <Th>Nature</Th>
              <Th align="right">INR</Th>
              <Th>Part</Th>
              <Th align="right">Tax</Th>
              <Th>15CB</Th>
              <Th>SRN</Th>
              <Th>Funds</Th>
            </tr>
          </THead>
          <tbody>
            {remittances.map((entry) => {
              const picked = determine15CAPart(entry);
              const gate = canReleaseFunds(entry);
              return (
                <Tr key={entry.id}>
                  <Td mono>{formatDate(entry.date)}</Td>
                  <Td>
                    <p className="text-xs">{entry.partyName}</p>
                    <p className="font-mono text-[9px] text-muted-foreground">
                      {entry.partyCountry} · {entry.partyPan ?? 'no PAN'}
                    </p>
                  </Td>
                  <Td>{entry.natureOfPayment}</Td>
                  <Td mono align="right">{formatINR(entry.rupeeValue)}</Td>
                  <Td mono>{picked.part}</Td>
                  <Td mono align="right">{formatINR(entry.taxAmount)}</Td>
                  <Td mono>{entry.fifteenCB?.number ?? '—'}</Td>
                  <Td mono>{entry.srn ?? 'pending'}</Td>
                  <Td>
                    <span className={cn('font-mono text-[10px] uppercase', gate.ok ? 'text-brand-green' : 'text-brand-red')}>
                      {gate.ok ? 'release' : 'hold'}
                    </span>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <Empty>No foreign remittance logged. 15CA is per remittance, so the SRN belongs to the payment, not the vendor (UI-605).</Empty>
      )}
    </div>
  );
}

/** Tiny prompt shim — the app has no window.prompt discipline for compliance capture. */
function window0(fallback: string, title: string): string | null {
  const answer = typeof window === 'undefined' ? null : window.prompt(title, fallback);
  return answer && answer.trim() ? answer.trim() : null;
}

/* ------------------------------------------------------------------ *
 * App. J — the reference master, with the citation on every row
 * ------------------------------------------------------------------ */

function MasterPanel({ dataset, fyStart, today }: { dataset: ErpDataset; fyStart: number; today: ISODate }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'sections' | 'collections' | 'summary'>('sections');
  const sections = useMemo(() => searchSections(query, true), [query]);
  const collections = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return TCS_TYPES;
    return TCS_TYPES.filter((row) =>
      [row.key, row.code ?? '', row.event, row.act2025, row.legacyCite].join(' ').toLowerCase().includes(needle),
    );
  }, [query]);
  const summary = useMemo(() => fySectionSummary({ dataset, fyStartYear: fyStart, today }), [dataset, fyStart, today]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          ariaLabel="Master table"
          value={kind}
          onChange={(value) => setKind(value as typeof kind)}
          items={[
            { id: 'sections', label: 'TDS sections', count: TDS_SECTIONS.length },
            { id: 'collections', label: 'TCS codes', count: TCS_TYPES.length },
            { id: 'summary', label: 'FY position', count: summary.length },
          ]}
        />
        <div className="min-w-[240px] flex-1">
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search 194C, rent, 206AA, scrap…" />
        </div>
      </div>

      {kind === 'sections' ? (
        <Table minWidth={1240}>
          <THead>
            <tr>
              <Th>Section</Th>
              <Th>Payment heads</Th>
              <Th>Subject</Th>
              <Th align="right">Rate</Th>
              <Th>Threshold</Th>
              <Th>Aggregate</Th>
              <Th>Voucher</Th>
              <Th>206AA</Th>
              <Th>Form</Th>
              <Th>Source</Th>
            </tr>
          </THead>
          <tbody>
            {sections.map((row) => (
              <Tr key={row.key}>
                <Td mono>
                  <p className="text-xs font-medium">{row.legacySection}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{row.act2025}</p>
                </Td>
                <Td mono>
                  {row.paymentCode ?? <span className="text-brand-amber">code pending</span>}
                  {row.challanCumStatement ? <p className="font-mono text-[9px] text-muted-foreground">141 · {row.challanHead}</p> : null}
                </Td>
                <Td>
                  <p className="text-xs">{row.subject}</p>
                  {row.unconfirmed ? <p className="text-[10px] text-brand-amber">{row.unconfirmed}</p> : null}
                </Td>
                <Td mono align="right">
                  {row.rate === null ? 'slab' : `${row.rate}%`}
                  {row.rateOther !== null ? <p className="font-mono text-[9px] text-muted-foreground">{row.rateOther}% others</p> : null}
                </Td>
                <Td mono>
                  {row.thresholdSingle ? formatINR(row.thresholdSingle) : row.thresholdOther ? formatINR(row.thresholdOther) : '—'}
                  {row.thresholdSenior ? <p className="font-mono text-[9px] text-muted-foreground">senior {formatINR(row.thresholdSenior)}</p> : null}
                  {row.thresholdOther && row.thresholdSingle ? (
                    <p className="font-mono text-[9px] text-muted-foreground">others {formatINR(row.thresholdOther)}</p>
                  ) : null}
                </Td>
                <Td mono>{row.aggregate}</Td>
                <Td className="text-[11px]">{row.typicalVouchers}</Td>
                <Td mono>{row.panUpliftCeiling === null ? '20%' : `${row.panUpliftCeiling}% cap`}</Td>
                <Td mono>
                  {row.form}
                  <p className="font-mono text-[9px] text-muted-foreground">{row.formLegacy}</p>
                </Td>
                <Td mono className="whitespace-nowrap text-[9px] text-muted-foreground">
                  {row.sourceRef}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      {kind === 'collections' ? (
        <Table minWidth={1160}>
          <THead>
            <tr>
              <Th>Code</Th>
              <Th>Section</Th>
              <Th>Event</Th>
              <Th align="right">Rate</Th>
              <Th>Threshold</Th>
              <Th>Turnover floor</Th>
              <Th>Aggregate</Th>
              <Th>Challan</Th>
              <Th>Certificate</Th>
              <Th>Source</Th>
            </tr>
          </THead>
          <tbody>
            {collections.map((row) => (
              <Tr key={row.key}>
                <Td mono>
                  {row.code ?? <span className="text-brand-amber">nil</span>}
                  {!row.active ? <p className="font-mono text-[9px] text-brand-red">withdrawn {formatDate(row.withdrawnOn ?? '2025-04-01')}</p> : null}
                </Td>
                <Td mono>
                  <p className="text-xs">{row.legacyCite}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{row.act2025}</p>
                </Td>
                <Td>
                  <p className="text-xs">{row.event}</p>
                  {row.itemCategories.length ? (
                    <p className="font-mono text-[9px] text-muted-foreground">{row.itemCategories.join(' / ')}</p>
                  ) : null}
                  {row.hsnPrefixes.length ? <p className="font-mono text-[9px] text-muted-foreground">HSN {row.hsnPrefixes.join(', ')}</p> : null}
                </Td>
                <Td mono align="right">
                  {row.rate === null ? '—' : `${row.rate}%`}
                  {row.rateHigh !== null && row.rateHighAbove ? (
                    <p className="font-mono text-[9px] text-muted-foreground">
                      {row.rateHigh}% above {formatINR(row.rateHighAbove)}
                    </p>
                  ) : null}
                  {row.priorRate !== null && row.rate !== row.priorRate ? (
                    <p className="font-mono text-[9px] text-muted-foreground">was {row.priorRate}%</p>
                  ) : null}
                </Td>
                <Td mono>{row.valueThreshold ? formatINR(row.valueThreshold) : '—'}</Td>
                <Td mono>{row.sellerTurnoverThreshold ? formatINR(row.sellerTurnoverThreshold) : '—'}</Td>
                <Td mono>{row.aggregate}</Td>
                <Td mono>
                  {row.challanHead}
                  <span className="text-muted-foreground"> · {row.challanSubHead}</span>
                </Td>
                <Td mono>
                  {row.certificate}
                  <p className="font-mono text-[9px] text-muted-foreground">{row.certificateLegacy}</p>
                </Td>
                <Td mono className="whitespace-nowrap text-[9px] text-muted-foreground">
                  {row.sourceRef}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      {kind === 'summary' ? (
        <Table minWidth={1020}>
          <THead>
            <tr>
              <Th>Section</Th>
              <Th>Quarter</Th>
              <Th>Sub-head</Th>
              <Th>Deductee</Th>
              <Th>Vouchers</Th>
              <Th align="right">Deducted</Th>
              <Th align="right">Deposited</Th>
              <Th align="right">Shortfall</Th>
              <Th align="right">Interest</Th>
              <Th align="right">16(2) fee</Th>
              <Th>Due</Th>
              <Th>State</Th>
            </tr>
          </THead>
          <tbody>
            {summary.map((row) => (
              <Tr key={`${row.section}-${row.quarter}-${row.sub_head}`}>
                <Td mono>
                  <p className="text-xs">{row.section}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{row.nature}</p>
                </Td>
                <Td mono>{row.quarter}</Td>
                <Td mono>{row.sub_head}</Td>
                <Td>
                  <p className="text-xs">{row.parties}</p>
                  <p className="font-mono text-[9px] text-muted-foreground">{row.pan}</p>
                </Td>
                <Td mono>{row.vouchers}</Td>
                <Td mono align="right">{formatINR(row.deducted)}</Td>
                <Td mono align="right">{formatINR(row.deposited)}</Td>
                <Td mono align="right">{row.shortfall ? formatINR(row.shortfall) : '—'}</Td>
                <Td mono align="right">{row.interest ? formatINR(row.interest) : '—'}</Td>
                <Td mono align="right">{row.late_fee ? formatINR(row.late_fee) : '—'}</Td>
                <Td mono>
                  {formatDate(row.due_date)}
                  {row.days_late ? <p className="font-mono text-[9px] text-brand-red">+{row.days_late}d</p> : null}
                </Td>
                <Td mono>{row.state}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        Every row carries its blueprint line. Rows marked <span className="text-brand-amber">pending</span> or{' '}
        <span className="text-brand-red">withdrawn</span> follow App. N — the export stays blocked until the code or rate is
        confirmed, so a guessed payment code never reaches TRACES.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The workspace
 * ------------------------------------------------------------------ */

export function TdsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const [tab, setTab] = useState<TabId>('books');
  const [quarter, setQuarter] = useState<QuarterId>(() => quarterOf(today));
  const [fyStart, setFyStart] = useState<number>(() => financialYearStartYear(today));
  const stored = readComplianceEvents<DeductorIdentity>(dataset, 'tds/deductor-identity');
  const [identity, setIdentity] = useState<DeductorIdentity | null>(null);
  const [editingId, setEditingId] = useState(false);
  const [form, setForm] = useState<{ name: string; tan: string; pan: string; address: string }>({
    name: client.businessName,
    tan: '',
    pan: panFromGstin(client.gstin) ?? '',
    address: '',
  });
  const deductor: DeductorIdentity = identity ?? stored[stored.length - 1] ?? {
    name: client.businessName,
    tan: '',
    pan: panFromGstin(client.gstin),
    gstin: client.gstin,
  };
  const fyOptions = useMemo(() => {
    const keys = new Set<number>([financialYearStartYear(today)]);
    for (const row of allDeductions(dataset)) keys.add(financialYearStartYear(row.date));
    for (const challan of dataset.tdsChallans) keys.add(financialYearStartYear(challan.depositDate));
    for (const record of readFiledStatements(dataset)) keys.add(record.fyStartYear);
    return Array.from(keys).sort((a, b) => b - a);
  }, [dataset, today]);
  const deductions = useMemo(() => allDeductions(dataset), [dataset]);
  const missingTan = !isValidTan(deductor.tan);

  const saveIdentity = () => {
    const next: DeductorIdentity = {
      name: form.name.trim() || client.businessName,
      tan: form.tan.trim().toUpperCase(),
      pan: form.pan.trim().toUpperCase() || panFromGstin(client.gstin),
      gstin: client.gstin,
      address: form.address.trim(),
      pinVerified: !!form.address.trim(),
    };
    if (next.tan && !isValidTan(next.tan)) {
      toast('A TAN is four letters, nine digits and one letter — CHNC01234F (App. J.1 line 4920)', 'error');
      return;
    }
    setIdentity(next);
    dispatch({ type: 'dataset/patch', clientId: client.id, patch: {}, ...complianceEvent('tds/deductor-identity', next) });
    toast(next.tan ? `Deductor identity saved · TAN ${next.tan}` : 'Deductor identity saved — TAN still pending', 'success');
    setEditingId(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">TDS &amp; TCS compliance</h2>
          <p className="text-xs text-muted-foreground">
            TAN <span className="font-mono">{deductor.tan || 'not captured'}</span> · PAN{' '}
            <span className="font-mono">{deductor.pan ?? 'derived from GSTIN'}</span> · {deductions.length} deduction position(s) ·{' '}
            {dataset.tdsChallans.length} challan(s)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Financial year"
            value={String(fyStart)}
            onChange={(event) => setFyStart(Number(event.target.value))}
          >
            {fyOptions.map((year) => (
              <option key={year} value={year}>
                {fyLabel(year)}
              </option>
            ))}
          </Select>
          <Select aria-label="Quarter" value={quarter} onChange={(event) => setQuarter(event.target.value as QuarterId)}>
            {QUARTERS.map((entry) => (
              <option key={entry} value={entry}>
                {entry} · {quarterWindow(entry, fyStart).from.slice(0, 7)}–{quarterWindow(entry, fyStart).to.slice(0, 7)}
              </option>
            ))}
          </Select>
          <Button variant="secondary" size="sm" onClick={() => { setForm({ name: deductor.name, tan: deductor.tan, pan: deductor.pan ?? '', address: deductor.address ?? '' }); setEditingId(true); }}>
            <ShieldCheck className="size-3.5" />
            Deductor identity
          </Button>
        </div>
      </div>

      {missingTan ? (
        <Banner tone="amber">
          <p className="text-xs">
            No TAN on file, so 26Q/24Q/27Q and every certificate will be rejected by the portal. Capture it once — the number is
            printed on the Form 49A allotment letter and repeats on every challan (§30.1).{' '}
            <Button
              variant="link"
              size="sm"
              className="px-0"
              onClick={() => {
                setForm({ name: deductor.name, tan: deductor.tan, pan: deductor.pan ?? '', address: deductor.address ?? '' });
                setEditingId(true);
              }}
            >
              Add TAN
            </Button>
          </p>
        </Banner>
      ) : null}

      <Tabs
        ariaLabel="TDS workspace"
        value={tab}
        onChange={(value) => setTab(value as TabId)}
        items={[
          { id: 'books', label: 'Books', count: deductions.length },
          { id: 'challans', label: 'Challans', count: dataset.tdsChallans.length },
          { id: 'statements', label: 'Statements' },
          { id: 'form141', label: 'Form 141' },
          { id: 'traces', label: 'TRACES' },
          { id: 'certificates', label: 'Certificates' },
          { id: 'foreign', label: 'Foreign / 15CA' },
          { id: 'master', label: 'Master (App. J)' },
        ]}
      />

      {tab === 'books' ? <DeductionBooks dataset={dataset} today={today} /> : null}
      {tab === 'challans' ? (
        <ChallanRegister dataset={dataset} clientId={client.id} today={today} quarter={quarter} fyStart={fyStart} />
      ) : null}
      {tab === 'statements' ? (
        <StatementWorkbench
          dataset={dataset}
          clientId={client.id}
          today={today}
          deductor={deductor}
          quarter={quarter}
          fyStart={fyStart}
          needTan={() => {
            setForm({ name: deductor.name, tan: deductor.tan, pan: deductor.pan ?? '', address: deductor.address ?? '' });
            setEditingId(true);
          }}
        />
      ) : null}
      {tab === 'form141' ? <Form141Panel dataset={dataset} today={today} deductor={deductor} fyStart={fyStart} /> : null}
      {tab === 'traces' ? <TracesPanel dataset={dataset} clientId={client.id} /> : null}
      {tab === 'certificates' ? (
        <CertificatePanel dataset={dataset} today={today} deductor={deductor} quarter={quarter} fyStart={fyStart} />
      ) : null}
      {tab === 'foreign' ? (
        <ForeignPanel dataset={dataset} clientId={client.id} today={today} deductor={deductor} />
      ) : null}
      {tab === 'master' ? <MasterPanel dataset={dataset} fyStart={fyStart} today={today} /> : null}

      <Dialog
        open={editingId}
        onClose={() => setEditingId(false)}
        title="Deductor identity"
        description="The TAN, PAN and address the portal expects on every statement, challan and certificate (App. J.1 line 4920)."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditingId(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveIdentity}>
              <Check className="size-3.5" />
              Save identity
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Legal name">
            <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label="TAN" hint="Format AAAAA-9999-A · leave blank until Form 49A arrives">
            <Input value={form.tan} onChange={(event) => setForm({ ...form, tan: event.target.value.toUpperCase() })} placeholder="CHNC01234F" />
          </Field>
          <Field label="PAN" hint={panFromGstin(client.gstin) ? `Derived from GSTIN ${client.gstin}` : 'Enter it — GSTIN is absent'}>
            <Input value={form.pan} onChange={(event) => setForm({ ...form, pan: event.target.value.toUpperCase() })} />
          </Field>
          <Field label="Address as registered" hint="Statements carry the PINS-verified address (§30.4)">
            <Input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}


