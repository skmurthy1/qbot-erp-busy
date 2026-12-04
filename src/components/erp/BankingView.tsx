import { AlertTriangle, Ban, Check, Download, FileSpreadsheet, RotateCcw, Send, Upload, Wand2, X } from 'lucide-react';
import { Fragment, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import { useOperator } from '@/components/erp/OperatorContext';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ChequeClearingStatus, ChequePayableAt, ChequeReturnCode } from '@/types/erp';
import type { PdcStatus } from '@/lib/pdc';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { formatDate, formatShortDate } from '@/lib/date';
import { flushCloudWithin } from '@/lib/cloudFlush';
import { formatINR, formatINRDecimal } from '@/lib/money';
import {
  BRS_CSV_TEMPLATE,
  autoMatches,
  bankRows,
  bookRows,
  brsSummary,
  matchCandidates,
  parseBankCsv,
  sameStatement,
} from '@/lib/brs';
import {
  LEGAL_TRANSITIONS,
  PAYABLE_AT,
  outstandingInstruments,
  pdcRegister,
  pdcSummary,
  storedStatus,
} from '@/lib/pdc';
import { downloadText, downloadWorkbook } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type TabId = 'brs' | 'pdc';
type PdcFilter = 'all' | PdcStatus;

const PDC_STATUS_META: Record<PdcStatus, { label: string; className: string; dot: string; blurb: string }> = {
  pending: { label: 'Post-dated', className: 'text-primary', dot: 'bg-primary', blurb: 'Not yet due' },
  due: { label: 'Due for banking', className: 'text-brand-amber', dot: 'bg-brand-amber', blurb: 'Reached its date' },
  presented: { label: 'Presented', className: 'text-primary', dot: 'bg-primary', blurb: 'With the bank, awaiting clearing' },
  cleared: { label: 'Cleared', className: 'text-brand-green', dot: 'bg-brand-green', blurb: 'Money moved' },
  bounced: { label: 'Bounced', className: 'text-brand-red', dot: 'bg-brand-red', blurb: 'Returned unpaid' },
  stopped: { label: 'Stop-pay', className: 'text-brand-red', dot: 'bg-brand-red', blurb: 'Instructed, still outstanding' },
  cancelled: { label: 'Cancelled', className: 'text-muted-foreground', dot: 'bg-muted-foreground', blurb: 'Number retired' },
  stale: { label: 'Stale', className: 'text-brand-amber', dot: 'bg-brand-amber', blurb: 'Past 91 days — needs re-issue' },
};

/** The button labels per transition, so the register reads as actions and not as state names. */
const TRANSITION_LABEL: Record<ChequeClearingStatus, string> = {
  pending: 'Reopen',
  presented: 'Present',
  cleared: 'Clear',
  bounced: 'Bounce',
  stopped: 'Stop-pay',
  cancelled: 'Cancel',
};

/** §21.2 — the four reasons a return memo actually carries. */
const RETURN_CODES: { id: ChequeReturnCode; label: string }[] = [
  { id: 'funds-insufficient', label: 'Funds insufficient' },
  { id: 'signature-mismatch', label: 'Signature mismatch' },
  { id: 'stop-payment', label: 'Stop of payment' },
  { id: 'account-closed', label: 'Account closed' },
  { id: 'other', label: 'Other' },
];

/** Which transitions need a reason before the register will accept them. */
const NEEDS_REASON: ChequeClearingStatus[] = ['bounced', 'stopped', 'cancelled'];

function dayGap(from: ISODate, to: ISODate): number {
  return Math.round(
    (new Date(`${from}T00:00:00`).getTime() - new Date(`${to}T00:00:00`).getTime()) / 86_400_000,
  );
}

export function BankingView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { operator, can } = useOperator();
  const dataset = datasetFor(state, client.id);
  /** Every cheque transition is an alteration of a posted record, so it needs the alter right. */
  const mayMove = can('voucher.alter');
  const who = operator?.name || client.ownerName || 'Workspace user';

  const [tab, setTab] = useState<TabId>('brs');
  const [pasted, setPasted] = useState('');
  const [pdcFilter, setPdcFilter] = useState<PdcFilter>('all');
  /** P-179 — the instrument whose action panel is open, plus what the panel collects. */
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<ChequeClearingStatus | null>(null);
  const [reason, setReason] = useState('');
  const [reasonCode, setReasonCode] = useState<ChequeReturnCode>('funds-insufficient');
  const [charge, setCharge] = useState('');
  const [reissueNumber, setReissueNumber] = useState('');
  const [reissueDate, setReissueDate] = useState<ISODate>(today);
  const fileRef = useRef<HTMLInputElement>(null);

  const brs = dataset.brs;
  const books = useMemo(() => bookRows(dataset, brs.matches), [dataset, brs]);
  const banks = useMemo(() => bankRows(brs.lines, brs.matches), [brs]);
  const summary = useMemo(
    () => brsSummary(dataset, brs.lines, brs.matches),
    [dataset, brs],
  );
  const candidates = useMemo(
    () => matchCandidates(dataset, brs.lines, brs.matches),
    [dataset, brs],
  );

  const pdcRows = useMemo(() => pdcRegister(dataset, today), [dataset, today]);
  const pdcPrintRows = useMemo(() => pdcRegister(dataset, today, { order: 'number' }), [dataset, today]);
  const pdcCounts = useMemo(() => pdcSummary(dataset, today), [dataset, today]);
  const outstanding = useMemo(() => outstandingInstruments(pdcCounts), [pdcCounts]);
  const staleCount = pdcCounts.stale.count + pdcCounts.cancelled.count;
  const visiblePdc = pdcRows.filter((row) => pdcFilter === 'all' || row.status === pdcFilter);

  const importText = async (text: string, fileName: string) => {
    const lines = parseBankCsv(text);
    if (lines.length === 0) {
      toast('No statement rows found — check the CSV columns.', 'error');
      return;
    }
    if (sameStatement(brs.lines, lines)) {
      toast('This statement is already loaded — the reconciliation is unchanged.', 'default');
      return;
    }
    dispatch({
      type: 'brs/import',
      clientId: client.id,
      lines,
      fileName,
    });
    await flushCloudWithin();
    toast(`${lines.length} statement lines imported`, 'success');
    setPasted('');
  };

  const onFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => importText(String(reader.result ?? ''), file.name);
    reader.readAsText(file);
  };

  const autoMatchAll = async () => {
    const next = autoMatches(dataset, brs.lines, brs.matches);
    const added = next.length - brs.matches.length;
    for (const match of next.slice(brs.matches.length)) {
      dispatch({ type: 'brs/match', clientId: client.id, match });
    }
    if (added > 0) await flushCloudWithin();
    toast(
      added > 0
        ? `${added} entr${added === 1 ? 'y' : 'ies'} auto-matched`
        : 'No new matches found — reconcile manually below',
      added > 0 ? 'success' : 'default',
    );
  };

  const openBankLines = banks.filter((row) => !row.matchedBookId);

  const candidateLinesFor = (bookId: string) => {
    const entry = books.find((row) => row.entry.id === bookId)?.entry;
    if (!entry) return [];
    return openBankLines
      .filter((row) => {
        const bankNet = row.line.credit - row.line.debit;
        return bankNet === entry.debit - entry.credit && Math.abs(dayGap(row.line.date, entry.date)) <= 7;
      })
      .slice(0, 6);
  };

  const closePanel = () => {
    setOpenRow(null);
    setPendingMove(null);
    setReason('');
    setCharge('');
    setReissueNumber('');
    setReissueDate(today);
  };

  /** P-179 — every transition goes through the reducer, which refuses an illegal move. */
  const moveCheque = (
    voucherId: string,
    status: ChequeClearingStatus,
    extra: { reason?: string; reasonCode?: ChequeReturnCode; charge?: number } = {},
  ) => {
    dispatch({ type: 'pdc/status', clientId: client.id, voucherId, status, actor: who, ...extra });
    toast(
      status === 'stopped' && extra.charge
        ? `Stop-pay recorded · ₹${extra.charge.toFixed(2)} charged to Bank Charges`
        : `Cheque marked ${TRANSITION_LABEL[status].toLowerCase()}`,
      'success',
    );
    closePanel();
  };

  /** A one-click move needs no reason; anything that ends or freezes the instrument does. */
  const onAction = (voucherId: string, status: ChequeClearingStatus) => {
    if (NEEDS_REASON.includes(status)) {
      setOpenRow(voucherId);
      setPendingMove(status);
      return;
    }
    moveCheque(voucherId, status);
  };

  const submitReason = (voucherId: string) => {
    if (!pendingMove) return;
    if (pendingMove === 'bounced') {
      moveCheque(voucherId, 'bounced', { reason: reason.trim() || RETURN_CODES.find((c) => c.id === reasonCode)?.label, reasonCode });
      return;
    }
    if (pendingMove === 'stopped') {
      moveCheque(voucherId, 'stopped', { reason: reason.trim() || 'Instructed by the account holder', charge: Number(charge) || 0 });
      return;
    }
    moveCheque(voucherId, 'cancelled', { reason: reason.trim() || 'Mistake in the instrument' });
  };

  const setPayableAt = (voucherId: string, payableAt: ChequePayableAt) => {
    dispatch({ type: 'pdc/payable', clientId: client.id, voucherId, payableAt, actor: who });
    toast(`Marked ${PAYABLE_AT[payableAt].label.toLowerCase()} · ${PAYABLE_AT[payableAt].note}`, 'success');
  };

  const raiseReversal = (voucherId: string) => {
    dispatch({ type: 'pdc/reversal', clientId: client.id, voucherId, actor: who });
    toast('Dishonour journal posted · the party owes the amount again', 'success');
  };

  const reissue = (voucherId: string) => {
    const number = reissueNumber.trim();
    if (!number) {
      toast('Type the fresh cheque number first', 'error');
      return;
    }
    dispatch({
      type: 'pdc/reissue',
      clientId: client.id,
      voucherId,
      number,
      date: reissueDate,
      actor: who,
    });
    toast(`Instrument re-issued as ${number} · the retired number stays on the thread`, 'success');
    closePanel();
  };

  const exportBrs = () => {
    const rows: (string | number)[][] = [
      ['Nexora Books · Bank reconciliation', client.businessName],
      ['Statement', brs.fileName ?? '—', 'Imported', brs.importedAt ?? '—'],
      [],
      ['Book balance', summary.bookBalance],
      ['Statement balance', summary.bankBalance],
      ['Unreconciled difference', summary.difference],
      [],
      ['BOOK LEDGER ENTRIES'],
      ['Date', 'Voucher', 'Ledger', 'Narration', 'Debit', 'Credit', 'Status', 'Statement ref'],
      ...books.map((row) => {
        const line = brs.lines.find((entry) => entry.id === row.matchedLineId);
        return [
          row.entry.date,
          row.entry.voucherNumber,
          row.entry.ledgerName,
          row.entry.narration,
          row.entry.debit,
          row.entry.credit,
          line ? `Matched ${line.ref || line.narration}` : 'Open in books',
          line?.ref ?? '',
        ];
      }),
      [],
      ['BANK STATEMENT LINES'],
      ['Date', 'Narration', 'Reference', 'Debit', 'Credit', 'Status'],
      ...banks.map((row) => [
        row.line.date,
        row.line.narration,
        row.line.ref,
        row.line.debit,
        row.line.credit,
        row.matchedBookId ? 'Matched' : 'Open in statement',
      ]),
    ];
    downloadText(`nexora-brs-${today}.csv`, toCsv(rows), 'text/csv');
    toast('Reconciliation CSV downloaded', 'success');
  };

  /**
   * SPEC-132 — the printable instrument register runs by cheque number within the
   * book, because that is the order it gets ticked against the physical book in.
   * One grid feeds both downloads, so the CSV and the workbook can never disagree.
   */
  const registerRows = (): (string | number)[][] => [
    ['Nexora Books · Cheque and instrument register', client.businessName, client.gstin],
    ['As at', today],
    ['Outstanding instruments', outstanding.count, formatINRDecimal(outstanding.value)],
    [],
    ['Cheque', 'Book type', 'Voucher', 'Voucher date', 'Party', 'Direction', 'Cheque date', 'Amount', 'Status', 'Reason / memo', 'Bank date', 'Re-issued from', 'Last action by'],
    ...pdcPrintRows.map((row) => [
      row.chequeNumber,
      PAYABLE_AT[row.payableAt].label,
      row.voucher.number,
      formatDate(row.voucher.date),
      row.voucher.partyName,
      row.direction === 'in' ? 'Cheque received' : 'Cheque issued',
      formatDate(row.chequeDate),
      row.voucher.total,
      PDC_STATUS_META[row.status].label,
      row.reason ?? '',
      row.bankDate ? formatDate(row.bankDate) : '',
      row.voucher.cheque?.reissuedFrom ?? '',
      row.voucher.cheque?.actedBy ?? '',
    ]),
  ];

  const exportRegister = (kind: 'csv' | 'xlsx') => {
    const rows = registerRows();
    if (kind === 'xlsx') {
      downloadWorkbook(
        `nexora-cheque-register-${today}.xlsx`,
        [
          {
            name: 'Instrument register',
            headerRow: 5,
            rows,
            widths: [12, 14, 20, 14, 28, 16, 14, 14, 16, 34, 14, 16, 18],
            note: `${pdcPrintRows.length} instruments · amounts are the voucher total, so a stopped or stale cheque still shows as owed.`,
          },
          {
            name: 'Status summary',
            headerRow: 2,
            rows: [
              ['Status', 'Count', 'Value'],
              ...(Object.keys(PDC_STATUS_META) as PdcStatus[]).map((status) => [
                PDC_STATUS_META[status].label,
                pdcCounts[status].count,
                pdcCounts[status].value,
              ]),
              [],
              ['Outstanding (still owed)', outstanding.count, outstanding.value],
            ],
          },
        ],
        { title: `${client.businessName} · cheque register`, subject: `As at ${today}`, creator: 'Nexora Books' },
      );
      toast('Cheque register workbook downloaded · 2 sheets', 'success');
      return;
    }
    downloadText(`nexora-cheque-register-${today}.csv`, toCsv(rows), 'text/csv');
    toast('Cheque register CSV downloaded', 'success');
  };

  return (
    <div className="space-y-4">
      <Tabs
        ariaLabel="Banking sections"
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        items={[
          { id: 'brs', label: 'Bank reconciliation' },
          {
            id: 'pdc',
            label: 'Post-dated cheques',
            count: pdcCounts.pending.count + pdcCounts.due.count,
          },
        ]}
      />

      {tab === 'brs' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Book balance"
              value={formatINR(summary.bookBalance)}
              note="Bank ledgers + opening"
            />
            <KpiCard
              label="Statement balance"
              value={formatINR(summary.bankBalance)}
              note={brs.fileName ?? 'Import a bank CSV'}
            />
            <KpiCard
              label="Unreconciled difference"
              value={formatINR(Math.abs(summary.difference))}
              note={summary.difference === 0 ? 'Books match the statement' : 'Books minus statement'}
            />
            <KpiCard
              label="Matched entries"
              value={String(summary.matchedCount)}
              note={`${summary.unreconciledBook.count} in books · ${summary.unreconciledBank.count} in statement`}
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div>
                <h2 className="font-serif text-base">Bank statement</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Import the CSV your bank or CA exports, then match it against the book
                  ledger automatically.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
                  <Upload className="size-3.5" />
                  Import CSV
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    downloadText('nexora-brs-template.csv', BRS_CSV_TEMPLATE, 'text/csv')
                  }
                >
                  <Download className="size-3.5" />
                  Template
                </Button>
                <Button variant="secondary" size="sm" onClick={autoMatchAll} disabled={!brs.lines.length}>
                  <Wand2 className="size-3.5" />
                  Auto-match
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={exportBrs}
                  disabled={!brs.lines.length}
                >
                  <Download className="size-3.5" />
                  Export BRS
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!brs.lines.length}
                  onClick={() => {
                    dispatch({ type: 'brs/reset', clientId: client.id });
                    toast('Statement cleared', 'success');
                  }}
                >
                  <X className="size-3.5" />
                  Clear
                </Button>
              </div>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.txt"
              className="hidden"
              onChange={(event) => {
                onFile(event.target.files?.[0] ?? null);
                event.target.value = '';
              }}
            />
            <div className="grid gap-2 px-4 py-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Or paste statement rows
                </span>
                <textarea
                  value={pasted}
                  onChange={(event) => setPasted(event.target.value)}
                  rows={3}
                  placeholder="Date,Narration,Reference,Debit,Credit&#10;2026-11-02,UPI Neemuch Textiles,UTR8831,,24500.00"
                  className="mt-1 w-full rounded-sm border border-border bg-background px-2.5 py-2 font-mono text-xs outline-none focus:border-primary"
                />
              </label>
              <Button
                size="sm"
                disabled={!pasted.trim()}
                onClick={() => importText(pasted, 'pasted-statement.csv')}
              >
                <Check className="size-3.5" />
                Load rows
              </Button>
            </div>
            {candidates.length > 0 ? (
              <p className="border-t border-border bg-primary/5 px-4 py-2 text-xs text-muted-foreground">
                <Wand2 className="mr-1 inline size-3" />
                {candidates.length} possible match{candidates.length === 1 ? '' : 'es'} found —
                run Auto-match or pair them below.
              </p>
            ) : null}
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-serif text-sm">Book ledger (bank account)</h3>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {summary.unreconciledBook.count} open · {formatINR(summary.unreconciledBook.value)}
              </p>
            </div>
            <Table minWidth={860}>
              <THead>
                <tr>
                  <Th>Date</Th>
                  <Th>Voucher</Th>
                  <Th>Narration</Th>
                  <Th align="right">Debit</Th>
                  <Th align="right">Credit</Th>
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                {books.length === 0 ? (
                  <tr>
                    <Td colSpan={6} className="text-center text-muted-foreground">
                      No bank ledger entries yet — post a receipt or payment voucher first.
                    </Td>
                  </tr>
                ) : (
                  books.map((row) => {
                    const line = brs.lines.find((entry) => entry.id === row.matchedLineId);
                    const options = line ? [] : candidateLinesFor(row.entry.id);
                    return (
                      <Tr key={row.entry.id}>
                        <Td mono>{formatShortDate(row.entry.date)}</Td>
                        <Td mono>{row.entry.voucherNumber}</Td>
                        <Td>
                          <p className="text-xs">{row.entry.ledgerName}</p>
                          <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                            {row.entry.narration}
                          </p>
                        </Td>
                        <Td align="right" mono>
                          {row.entry.debit ? formatINRDecimal(row.entry.debit) : ''}
                        </Td>
                        <Td align="right" mono>
                          {row.entry.credit ? formatINRDecimal(row.entry.credit) : ''}
                        </Td>
                        <Td>
                          {line ? (
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center gap-1 text-xs text-brand-green">
                                <Check className="size-3" />
                                Matched
                              </span>
                              <button
                                type="button"
                                aria-label="Remove match"
                                title="Remove match"
                                onClick={() => {
                                  dispatch({
                                    type: 'brs/unmatch',
                                    clientId: client.id,
                                    match: { bookEntryId: row.entry.id, bankLineId: line.id },
                                  });
                                  toast('Match removed', 'success');
                                }}
                                className="rounded-sm p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-brand-red"
                              >
                                <X className="size-3" />
                              </button>
                            </div>
                          ) : options.length > 0 ? (
                            <select
                              aria-label={`Match ledger entry ${row.entry.voucherNumber} to a statement line`}
                              defaultValue=""
                              onChange={(event) => {
                                const bankLineId = event.target.value;
                                if (!bankLineId) return;
                                dispatch({
                                  type: 'brs/match',
                                  clientId: client.id,
                                  match: { bookEntryId: row.entry.id, bankLineId },
                                });
                                toast('Entry reconciled', 'success');
                              }}
                              className="h-7 rounded-sm border border-border bg-background px-1.5 font-mono text-[10px]"
                            >
                              <option value="">Match to…</option>
                              {options.map((option) => (
                                <option key={option.line.id} value={option.line.id}>
                                  {formatShortDate(option.line.date)} ·{' '}
                                  {option.line.narration.slice(0, 22)} ·{' '}
                                  {formatINR(Math.abs(option.line.credit - option.line.debit))}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-xs text-muted-foreground">Open</span>
                          )}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </tbody>
            </Table>
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-serif text-sm">Bank statement lines</h3>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {summary.unreconciledBank.count} open · {formatINR(summary.unreconciledBank.value)}
              </p>
            </div>
            <Table minWidth={760}>
              <THead>
                <tr>
                  <Th>Date</Th>
                  <Th>Narration</Th>
                  <Th>Ref</Th>
                  <Th align="right">Withdrawal</Th>
                  <Th align="right">Deposit</Th>
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                {banks.length === 0 ? (
                  <tr>
                    <Td colSpan={6} className="text-center text-muted-foreground">
                      Import a bank statement CSV to start reconciling.
                    </Td>
                  </tr>
                ) : (
                  banks.map((row) => (
                    <Tr key={row.line.id}>
                      <Td mono>{formatShortDate(row.line.date)}</Td>
                      <Td>
                        <p className="text-xs">{row.line.narration}</p>
                      </Td>
                      <Td mono>{row.line.ref || '—'}</Td>
                      <Td align="right" mono>
                        {row.line.debit ? formatINRDecimal(row.line.debit) : ''}
                      </Td>
                      <Td align="right" mono>
                        {row.line.credit ? formatINRDecimal(row.line.credit) : ''}
                      </Td>
                      <Td>
                        {row.matchedBookId ? (
                          <span className="inline-flex items-center gap-1 text-xs text-brand-green">
                            <Check className="size-3" />
                            Matched in books
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not in books</span>
                        )}
                      </Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Auto-match pairs equal amounts within 7 days, then scores narration overlap · demo only
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'pdc' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Outstanding instruments"
              value={formatINR(outstanding.value)}
              note={`${outstanding.count} cheques still owed — cleared money is not counted`}
            />
            <KpiCard
              label="Due for banking"
              value={formatINR(pdcCounts.due.value)}
              note={`${pdcCounts.due.count} reached their date`}
            />
            <KpiCard
              label="With the bank"
              value={formatINR(pdcCounts.presented.value)}
              note={`${pdcCounts.presented.count} presented, awaiting clearing`}
            />
            <KpiCard
              label="Bounced or stopped"
              value={formatINR(pdcCounts.bounced.value + pdcCounts.stopped.value)}
              note={`${pdcCounts.bounced.count} returned · ${pdcCounts.stopped.count} stop-pay · still owed`}
            />
          </section>

          {staleCount > 0 ? (
            <p className="flex items-start gap-2 rounded-sm border border-brand-amber/40 bg-brand-amber/5 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-brand-amber" />
              <span>
                {pdcCounts.stale.count} instrument{pdcCounts.stale.count === 1 ? '' : 's'} past 91
                days
                {pdcCounts.cancelled.count > 0
                  ? ` · ${pdcCounts.cancelled.count} cancelled number${pdcCounts.cancelled.count === 1 ? '' : 's'} retired`
                  : ''}
                {' — '}a stale cheque has to be re-issued under a fresh number before the bank will
                take it.
              </span>
            </p>
          ) : null}

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <p className="max-w-xl text-xs text-muted-foreground">
                Every instrument the company holds or owes, with the state the bank is in. A
                stop-pay keeps the amount owed; a bounce can be reversed into a journal; a
                cancelled number is retired and never reused.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => exportRegister('xlsx')}
                  disabled={!pdcRows.length}
                >
                  <FileSpreadsheet className="size-3.5" />
                  Excel register
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => exportRegister('csv')}
                  disabled={!pdcRows.length}
                >
                  <Download className="size-3.5" />
                  CSV
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1 border-t border-border px-4 py-2">
              {(['all', ...Object.keys(PDC_STATUS_META)] as PdcFilter[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={pdcFilter === id}
                  onClick={() => setPdcFilter(id)}
                  className={cn(
                    'rounded-sm px-2.5 py-1.5 text-xs font-medium transition-colors',
                    pdcFilter === id
                      ? 'bg-card text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {id === 'all' ? 'All' : PDC_STATUS_META[id].label}
                  <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                    {id === 'all' ? pdcRows.length : pdcCounts[id].count}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <Table minWidth={1180}>
            <THead>
              <tr>
                <Th>Voucher</Th>
                <Th>Party</Th>
                <Th>Direction</Th>
                <Th>Cheque</Th>
                <Th>Cheque date</Th>
                <Th align="right">Amount</Th>
                <Th>Status</Th>
                <Th align="right">Actions</Th>
              </tr>
            </THead>
            <tbody>
              {visiblePdc.length === 0 ? (
                <tr>
                  <Td colSpan={8} className="text-center text-muted-foreground">
                    No instruments in this state — add a cheque number and a date on a bank receipt
                    or payment to start the register.
                  </Td>
                </tr>
              ) : (
                visiblePdc.map((row) => {
                  const stored = storedStatus(row.voucher.cheque);
                  const moves = mayMove ? LEGAL_TRANSITIONS[stored] : [];
                  const needsReversal =
                    row.status === 'bounced' && !row.voucher.cheque?.reversalVoucherId;
                  const needsReissue =
                    row.status === 'stale' || row.status === 'cancelled' || row.status === 'bounced';
                  const panelOpen = openRow === row.voucher.id;
                  return (
                    <Fragment key={row.voucher.id}>
                      <Tr>
                        <Td>
                          <p className="font-mono text-xs">{row.voucher.number}</p>
                          <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                            {formatShortDate(row.voucher.date)}
                            {row.voucher.effectiveDate &&
                            row.voucher.effectiveDate !== row.voucher.date
                              ? ` · counts ${formatShortDate(row.voucher.effectiveDate)}`
                              : ''}
                          </p>
                        </Td>
                        <Td>
                          <p className="text-xs">{row.voucher.partyName}</p>
                        </Td>
                        <Td>
                          <span
                            className={cn(
                              'font-mono text-[10px] uppercase tracking-[0.12em]',
                              row.direction === 'in' ? 'text-brand-green' : 'text-brand-red',
                            )}
                          >
                            {row.direction === 'in' ? 'Received' : 'Issued'}
                          </span>
                        </Td>
                        <Td>
                          <p className="font-mono text-xs">{row.chequeNumber}</p>
                          <select
                            aria-label={`How cheque ${row.chequeNumber} is payable`}
                            value={row.payableAt}
                            disabled={!mayMove}
                            onChange={(event) =>
                              setPayableAt(row.voucher.id, event.target.value as ChequePayableAt)
                            }
                            className="mt-1 h-6 rounded-sm border border-border bg-background px-1 font-mono text-[10px] disabled:opacity-50"
                          >
                            {(Object.keys(PAYABLE_AT) as ChequePayableAt[]).map((id) => (
                              <option key={id} value={id}>
                                {PAYABLE_AT[id].label}
                              </option>
                            ))}
                          </select>
                          {row.voucher.cheque?.reissuedFrom ? (
                            <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                              re-issued from {row.voucher.cheque.reissuedFrom}
                            </p>
                          ) : null}
                        </Td>
                        <Td mono>
                          {formatDate(row.chequeDate)}
                          {row.daysPastDate >= 91 && row.status !== 'cleared' ? (
                            <p className="mt-0.5 font-mono text-[9px] text-brand-amber">
                              {row.daysPastDate}d past date
                            </p>
                          ) : null}
                        </Td>
                        <Td align="right" mono>
                          {formatINRDecimal(row.voucher.total)}
                        </Td>
                        <Td>
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 text-xs',
                              PDC_STATUS_META[row.status].className,
                            )}
                          >
                            <span
                              className={cn('size-1.5 rounded-full', PDC_STATUS_META[row.status].dot)}
                            />
                            {PDC_STATUS_META[row.status].label}
                            {row.status === 'pending' ? (
                              <span className="font-mono text-[9px] text-muted-foreground">
                                · in {row.daysToDue}d
                              </span>
                            ) : null}
                          </span>
                          {row.reason ? (
                            <p className="mt-0.5 text-[10px] text-muted-foreground">
                              {row.reasonCode
                                ? `${RETURN_CODES.find((code) => code.id === row.reasonCode)?.label ?? row.reasonCode} · `
                                : ''}
                              {row.reason}
                            </p>
                          ) : null}
                          {row.bankDate ? (
                            <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                              bank {formatShortDate(row.bankDate)}
                            </p>
                          ) : null}
                        </Td>
                        <Td align="right">
                          <span className="inline-flex flex-wrap items-center justify-end gap-1">
                            {moves.map((status) => (
                              <button
                                key={status}
                                type="button"
                                title={`${TRANSITION_LABEL[status]} — ${PDC_STATUS_META[status].blurb}`}
                                aria-label={`${TRANSITION_LABEL[status]} cheque ${row.chequeNumber}`}
                                onClick={() => onAction(row.voucher.id, status)}
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] transition-colors',
                                  status === 'cleared' || status === 'pending'
                                    ? 'hover:bg-brand-green/10 hover:text-brand-green'
                                    : status === 'bounced' || status === 'stopped' || status === 'cancelled'
                                      ? 'hover:bg-brand-red/10 hover:text-brand-red'
                                      : 'hover:bg-muted hover:text-foreground',
                                )}
                              >
                                {status === 'cleared' ? <Check className="size-3" /> : null}
                                {status === 'presented' ? <Send className="size-3" /> : null}
                                {status === 'bounced' || status === 'stopped' ? <Ban className="size-3" /> : null}
                                {status === 'cancelled' ? <X className="size-3" /> : null}
                                {status === 'pending' ? <RotateCcw className="size-3" /> : null}
                                {TRANSITION_LABEL[status]}
                              </button>
                            ))}
                            {needsReversal ? (
                              <button
                                type="button"
                                title="Post the dishonour journal — the party owes the amount again"
                                onClick={() => raiseReversal(row.voucher.id)}
                                className="rounded-sm border border-brand-red/40 px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-red transition-colors hover:bg-brand-red/10"
                              >
                                Post reversal
                              </button>
                            ) : null}
                            {needsReissue ? (
                              <button
                                type="button"
                                title="Retire this number and carry the entry onto a fresh instrument"
                                onClick={() => {
                                  setOpenRow(row.voucher.id);
                                  setPendingMove(null);
                                }}
                                className="rounded-sm border border-border px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] transition-colors hover:bg-muted"
                              >
                                Re-issue
                              </button>
                            ) : null}
                          </span>
                        </Td>
                      </Tr>
                      {panelOpen ? (
                        <tr>
                          <Td colSpan={8} className="bg-muted/30">
                            {pendingMove ? (
                              <div className="flex flex-wrap items-end gap-3">
                                <label className="block">
                                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                                    {pendingMove === 'stopped'
                                      ? 'Stop-pay instruction'
                                      : pendingMove === 'bounced'
                                        ? 'Return memo'
                                        : 'Why the number is retired'}
                                  </span>
                                  <input
                                    value={reason}
                                    onChange={(event) => setReason(event.target.value)}
                                    placeholder={
                                      pendingMove === 'stopped'
                                        ? 'Payment countermanded — dispute over the invoice'
                                        : pendingMove === 'bounced'
                                          ? 'Memo 412 returned on 2026-11-18'
                                          : 'Written over by mistake'
                                    }
                                    className="mt-1 h-8 w-72 rounded-sm border border-border bg-card px-2 text-xs"
                                  />
                                </label>
                                {pendingMove === 'bounced' ? (
                                  <label className="block">
                                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                                      Bank code
                                    </span>
                                    <select
                                      value={reasonCode}
                                      onChange={(event) =>
                                        setReasonCode(event.target.value as ChequeReturnCode)
                                      }
                                      className="mt-1 h-8 w-44 rounded-sm border border-border bg-card px-2 text-xs"
                                    >
                                      {RETURN_CODES.map((code) => (
                                        <option key={code.id} value={code.id}>
                                          {code.label}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                ) : null}
                                {pendingMove === 'stopped' ? (
                                  <label className="block">
                                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                                      Bank charge (₹)
                                    </span>
                                    <input
                                      type="number"
                                      min="0"
                                      value={charge}
                                      onChange={(event) => setCharge(event.target.value)}
                                      placeholder="0"
                                      className="mt-1 h-8 w-28 rounded-sm border border-border bg-card px-2 font-mono text-xs"
                                    />
                                  </label>
                                ) : null}
                                <Button size="sm" onClick={() => submitReason(row.voucher.id)}>
                                  Confirm {pendingMove === 'stopped' ? 'stop-pay' : pendingMove}
                                </Button>
                                <Button variant="ghost" size="sm" onClick={closePanel}>
                                  Cancel
                                </Button>
                                {pendingMove === 'stopped' ? (
                                  <p className="text-[10px] text-muted-foreground">
                                    The charge posts Dr Bank Charges / Cr Bank. The instrument
                                    stays outstanding either way.
                                  </p>
                                ) : null}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-end gap-3">
                                <label className="block">
                                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                                    Fresh cheque number
                                  </span>
                                  <input
                                    value={reissueNumber}
                                    onChange={(event) => setReissueNumber(event.target.value)}
                                    placeholder="004513"
                                    className="mt-1 h-8 w-40 rounded-sm border border-border bg-card px-2 font-mono text-xs"
                                  />
                                </label>
                                <label className="block">
                                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                                    New cheque date
                                  </span>
                                  <input
                                    type="date"
                                    value={reissueDate}
                                    onChange={(event) => setReissueDate(event.target.value)}
                                    className="mt-1 h-8 rounded-sm border border-border bg-card px-2 font-mono text-xs"
                                  />
                                </label>
                                <Button size="sm" onClick={() => reissue(row.voucher.id)}>
                                  Re-issue instrument
                                </Button>
                                <Button variant="ghost" size="sm" onClick={closePanel}>
                                  Cancel
                                </Button>
                                <p className="text-[10px] text-muted-foreground">
                                  {row.chequeNumber} is retired and never reused; the new row keeps
                                  the thread.
                                </p>
                              </div>
                            )}
                          </Td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </Table>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Stale at 91 days · stop-pay and bounce keep the party owed · every transition is audited
          </p>
        </div>
      ) : null}
    </div>
  );
}
