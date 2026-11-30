import {
  BadgeCheck,
  BookX,
  Download,
  FileWarning,
  Gavel,
  Play,
  ReceiptText,
  Scale,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, nowISO } from '@/lib/date';
import {
  DISPOSITIONS,
  IMS_REJECT_REASONS,
  IMS_STATUS_LABEL,
  IMS_TRANSITIONS,
  amendmentDirection,
  bulkAcceptable,
  dispositionMeta,
  fyEndYearOf,
  imsStatusFor,
  normaliseDocNumber,
  overriddenByLaw,
  readImsDecisions,
  readItcDecisions,
  reconcile2b,
  reversalEntriesFor,
  statusAfterDecision,
  validateImsDecision,
  type DispositionBucket,
  type DispositionRow,
  type ImsStatus,
} from '@/lib/gstReconcile';
import { nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { periodBounds } from '@/lib/gstr2bImport';
import { purchaseLedgerName } from '@/lib/landed';
import { sumHeads, type HeadAmounts } from '@/lib/gstSetoff';
import { uid } from '@/lib/id';
import { formatINR, round2, toNumber } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-126 / P-127 / P-128 — the input tax credit workbench (§29.2, §29.3, §29.4).
 *
 * The reconciliation engine in `gstReconcile.ts` has existed since pass 4, and until this screen it
 * had nothing in front of it: nine dispositions, the IMS consent layer and the reversal journals
 * were computed by a module no operator could reach. This is that reach. The board states, for the
 * chosen return period, what GSTR-2B says, what the books say, where the two disagree, who owns each
 * line, how many days are left before the section 16(4) wall, and what the software is allowed to do
 * about it — which is the whole of §29.2's table, made clickable.
 *
 * What the screen deliberately does not do:
 *
 * — It never claims credit the statement has not given. Bucket 3 rows are unclaimable until the
 *   supplier files, and the row says so with a live day count rather than a colour.
 * — It never auto-posts the bucket 4 bill. The voucher is prefilled from the 2B row and a person
 *   presses save; §29.2's "always a human save" is the reason the dialog exists at all.
 * — It does not overwrite a decision. Both decision stores are append-only, so "we changed our mind
 *   in July after the supplier amended GSTR-1" is still there to be read, and the change log carries
 *   the same act as a sentence.
 * — It does not invent the Rule 42 numbers. The common credit and the turnover ratio are typed in,
 *   and until they are, bucket 8 shows the rows without a computed reversal.
 *
 * The 2B rows themselves arrive on the GST returns screen (P-125). In this demo workspace they are a
 * seeded extract, not a portal download, and the header says so rather than letting the figures look
 * like filed data.
 */

const BUCKET_TONE: Record<DispositionBucket, string> = {
  matched: 'bg-emerald-100 text-emerald-900',
  value_mismatch: 'bg-amber-100 text-amber-900',
  in_books_not_2b: 'bg-red-100 text-red-900',
  in_2b_not_books: 'bg-sky-100 text-sky-900',
  duplicate_supplier_entry: 'bg-violet-100 text-violet-900',
  rate_tax_type_mismatch: 'bg-amber-100 text-amber-900',
  blocked_ineligible: 'bg-stone-200 text-stone-800',
  pro_rata_reversal: 'bg-stone-200 text-stone-800',
  time_barred: 'bg-red-100 text-red-900',
};

const WALL_TONE = (days: number, expiring: boolean) =>
  days < 0
    ? 'text-red-700'
    : expiring
      ? 'text-amber-700'
      : days <= 30
        ? 'text-amber-700'
        : 'text-muted-foreground';

function cell(value: string | number): string {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Nearest GST slab to the tax actually on the 2B row, so the prefilled bill is not a guess at 18%. */
function slabFor(tax: number, taxable: number): number {
  if (taxable <= 0) return 0;
  const pct = (tax / taxable) * 100;
  return [0, 3, 5, 12, 18, 28].reduce(
    (best, slab) => (Math.abs(slab - pct) < Math.abs(best - pct) ? slab : best),
    0,
  );
}

type PanelId = 'board' | 'ims' | 'reversals' | 'log';

/**
 * GSTR-1A opens on the 11th of the month after the period and closes on the 20th, which is the gap
 * §27.1 line 2645 puts between the two due dates. Past it, an amendment waits for the next period, so
 * the panel has to know which side of the window today is.
 */
function insideGstr1aWindow(period: string, asOf: ISODate): boolean {
  const nextMonth = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1));
  const label = `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}`;
  if (asOf.slice(0, 7) !== label) return false;
  const day = Number(asOf.slice(8, 10));
  return day >= 11 && day <= 20;
}

interface DecideForm {
  bucket: DispositionBucket;
  actionTaken: string;
  overrideApprover: string;
  overrideReason: string;
}

interface ImsForm {
  direction: 'buyer' | 'supplier';
  action: 'accept' | 'partly' | 'reject' | 'hold';
  note: string;
  reasonCode: string;
  valueAccepted: string;
}

interface BookForm {
  ledgerName: string;
  date: ISODate;
}

export function ItcWorkbenchView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  // Deciding an ITC disposition is a filing act, and posting its reversal is an entry act; neither
  // belongs to a viewer. The reducer writes what it is told, so the gate lives here.
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);
  const actor = () => operator?.name || client.ownerName || 'Workspace user';
  const mayDecide = can('gst.file');
  const mayPost = can('voucher.post');

  /** Every month the statement actually covers, plus this one, newest first. */
  const periodOptions = useMemo(() => {
    const months = new Set<string>([today.slice(0, 7)]);
    for (const row of dataset.gstr2b) {
      if (/^\d{4}-\d{2}/.test(row.date)) months.add(row.date.slice(0, 7));
    }
    return [...months].sort((left, right) => (left < right ? 1 : -1));
  }, [dataset.gstr2b, today]);

  const [period, setPeriod] = useState(() => periodOptions[0]);
  const [panel, setPanel] = useState<PanelId>('board');
  const [bucketFilter, setBucketFilter] = useState<DispositionBucket | 'all'>('all');
  const [query, setQuery] = useState('');
  const [tolerance, setTolerance] = useState<'paisa' | 'one_rupee'>('paisa');
  const [expiringDays, setExpiringDays] = useState('30');
  const [asOf, setAsOf] = useState<ISODate>(today);
  const [gstr9FiledOn, setGstr9FiledOn] = useState('');
  const [commonIgst, setCommonIgst] = useState('');
  const [commonCgst, setCommonCgst] = useState('');
  const [commonSgst, setCommonSgst] = useState('');
  const [exemptTurnover, setExemptTurnover] = useState('');
  const [totalTurnover, setTotalTurnover] = useState('');

  const [decide, setDecide] = useState<{ row: DispositionRow; form: DecideForm } | null>(null);
  const [ims, setIms] = useState<{ row: DispositionRow; form: ImsForm } | null>(null);
  const [book, setBook] = useState<{ row: DispositionRow; form: BookForm } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const bounds = periodBoundsFor(period);

  const commonCredit: HeadAmounts = {
    IGST: toNumber(commonIgst),
    CGST: toNumber(commonCgst),
    SGST: toNumber(commonSgst),
  };
  const rule42 = useMemo(() => {
    const credit = round2(sumHeads(commonCredit));
    const total = toNumber(totalTurnover);
    if (credit <= 0 || total <= 0) return undefined;
    return {
      commonCredit,
      exemptTurnover: toNumber(exemptTurnover),
      totalTurnover: total,
    };
    // The heads object is rebuilt every render; the five inputs are the real dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commonIgst, commonCgst, commonSgst, exemptTurnover, totalTurnover]);

  const board = useMemo(
    () =>
      reconcile2b(dataset, {
        period,
        from: bounds.from,
        to: bounds.to,
        asOf,
        fyEndYear: fyEndYearOf(bounds.to),
        gstr9FiledOn: gstr9FiledOn.trim() || undefined,
        valueTolerance: tolerance,
        expiringWindowDays: Math.max(1, toNumber(expiringDays) || 30),
        rule42,
      }),
    [dataset, period, bounds.from, bounds.to, asOf, gstr9FiledOn, tolerance, expiringDays, rule42],
  );

  const drafts = useMemo(
    () =>
      reversalEntriesFor(board.rows, {
        period,
        from: bounds.from,
        to: bounds.to,
        asOf,
        fyEndYear: fyEndYearOf(bounds.to),
        gstr9FiledOn: gstr9FiledOn.trim() || undefined,
        rule42,
      }),
    [board.rows, period, bounds.from, bounds.to, asOf, gstr9FiledOn, rule42],
  );

  const visible = board.rows.filter((row) => {
    if (bucketFilter !== 'all' && row.bucket !== bucketFilter) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [row.docRef, row.supplierName, row.supplierGstin, row.docName, row.matchedVoucherNumber ?? '']
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });

  const decisions = readItcDecisions(dataset, period);
  const decidedDocs = new Set(decisions.map((row) => row.docRef));
  const undecided = board.rows.filter((row) => !decidedDocs.has(row.docRef)).length;
  const bulk = bulkAcceptable(board.rows);
  const bulkLive = bulk.ids.filter((id) => {
    const row = board.rows.find((entry) => entry.id === id);
    return row ? imsStatusFor(dataset, 'buyer', row.docRef) === 'pending' : false;
  });
  const blockedTotal = round2(sumHeads(board.ceiling.blocked));
  const claimableHeadsTotal = round2(sumHeads(board.ceiling.claimable));

  const exportCsv = () => {
    const head = [
      'Bucket',
      'Disposition',
      'Source',
      'Section',
      'Doc type',
      'Document',
      'Supplier',
      'GSTIN',
      'Doc date',
      'Taxable 2B',
      'Tax 2B',
      'Taxable books',
      'Tax books',
      'Difference',
      'Claimable',
      'At risk',
      'Owner',
      'Owner source',
      's.16(4) wall',
      'Days to wall',
      'Expiring',
      'IMS status',
      'Reversal rule',
      'Reversed amount',
      'Decided by',
      'Decided at',
      'Action taken',
      'Voucher',
      'Note',
    ];
    const lines = [
      `Nexora Books · ITC workbench,${client.businessName},${client.gstin}`,
      `Return period,${period} · ${bounds.from} to ${bounds.to},As of,${asOf},Value tolerance,${
        tolerance === 'one_rupee' ? '₹1 (recorded decision)' : 'paisa-exact'
      }`,
      `2B rows in slice,${dataset.gstr2b.length},Decided in period,${decisions.length},Undecided rows,${undecided}`,
      '',
      head.map(cell).join(','),
      ...visible.map((row) =>
        [
          row.bucketNumber,
          dispositionMeta(row.bucket).docName,
          row.source,
          row.sourceSection,
          row.docType,
          row.docRef,
          row.supplierName,
          row.supplierGstin,
          row.docDate,
          (row.taxable2b ?? '').toString(),
          (row.tax2b ? sumHeads(row.tax2b) : '').toString(),
          (row.taxableBooks ?? '').toString(),
          (row.taxBooks ? sumHeads(row.taxBooks) : '').toString(),
          row.difference.toFixed(2),
          row.claimable.toFixed(2),
          row.atRisk.toFixed(2),
          row.owner,
          row.ownerSource,
          row.wall,
          row.daysToWall,
          row.expiring ? 'yes' : 'no',
          row.imsStatus ? IMS_STATUS_LABEL[row.imsStatus].label : '',
          row.reversalRule ?? '',
          row.reversedAmount.toFixed(2),
          row.decidedBy ?? '',
          row.decidedAt ?? '',
          row.actionTaken ?? '',
          row.matchedVoucherNumber ?? '',
          row.note,
        ]
          .map(cell)
          .join(','),
      ),
    ];
    downloadText(`itc-workbench-${period}.csv`, `${lines.join('\n')}\n`, 'text/csv');
    toast(`${visible.length} disposition rows exported.`, 'success');
  };

  const openDecide = (row: DispositionRow) => {
    setErrors([]);
    setDecide({
      row,
      form: {
        bucket: row.bucket,
        actionTaken: row.actionTaken ?? dispositionMeta(row.bucket).action,
        overrideApprover: row.bucket === 'time_barred' ? actor() : '',
        overrideReason: '',
      },
    });
  };

  const saveDecision = () => {
    if (!decide) return;
    const form = decide.form;
    const found: string[] = [];
    if (!form.actionTaken.trim()) {
      found.push('Say what was done — “asked the supplier to file 1A” is the record an audit reads.');
    }
    if (form.bucket === 'time_barred' && (!form.overrideApprover.trim() || !form.overrideReason.trim())) {
      found.push('A time-barred expiry is approved explicitly, with a reason (§29.2 line 2868: never silently).');
    }
    if (!mayDecide) found.push('Deciding a disposition needs an operator holding gst.file.');
    if (found.length) {
      setErrors(found);
      return;
    }
    dispatch({
      type: 'itc/decide',
      clientId: client.id,
      actor: actor(),
      decision: {
        period,
        docRef: decide.row.docRef,
        bucket: form.bucket,
        actionTaken: form.actionTaken.trim(),
        // The tolerance the board was run at is part of the decision, not a setting nobody sees.
        toleranceUsed: tolerance,
        overrideApprover: form.overrideApprover.trim() || undefined,
        overrideReason: form.overrideReason.trim() || undefined,
      },
    });
    toast(
      `${decide.row.docRef} · ${dispositionMeta(form.bucket).docName} recorded for ${period}.`,
      'success',
    );
    setDecide(null);
    setErrors([]);
  };

  const openIms = (row: DispositionRow) => {
    setErrors([]);
    setIms({
      row,
      form: {
        direction: 'buyer',
        action: 'accept',
        note: '',
        reasonCode: '',
        valueAccepted: String(row.taxable2b ?? row.taxableBooks ?? ''),
      },
    });
  };

  const saveIms = () => {
    if (!ims) return;
    const form = ims.form;
    const decision = {
      ...form,
      docRef: ims.row.docRef,
      irn: undefined,
      valueAccepted: form.valueAccepted.trim() ? toNumber(form.valueAccepted) : undefined,
      reasonCode: form.reasonCode || undefined,
      note: form.note.trim(),
      decidedBy: actor(),
      decidedAt: nowISO(),
    };
    const found = validateImsDecision(decision);
    const current = imsStatusFor(dataset, form.direction, ims.row.docRef);
    const next = statusAfterDecision(current, decision);
    if (next === current) {
      found.push(
        `IMS cannot move ${IMS_STATUS_LABEL[current].label} to ${IMS_STATUS_LABEL[next].label} — §29.4 line 2884 needs an amendment, not an edit.`,
      );
    }
    if (!mayDecide) found.push('An IMS decision is a filing act; it needs gst.file.');
    if (found.length) {
      setErrors(found);
      return;
    }
    dispatch({ type: 'ims/decide', clientId: client.id, actor: actor(), decision });
    toast(`${ims.row.docRef} · ${IMS_STATUS_LABEL[next].label} on the ${form.direction} side.`, 'success');
    setIms(null);
    setErrors([]);
  };

  const acceptAll = () => {
    if (!mayDecide) {
      toast('Bulk accept is a filing act — it needs an operator holding gst.file.', 'error');
      return;
    }
    if (!bulkLive.length) {
      toast(
        bulk.ids.length
          ? 'Every no-mismatch row is already accepted in IMS, so there is nothing to accept.'
          : 'No row on this board is eligible: bulk accept is limited to matched rows with no difference (§29.4 line 2885).',
        'default',
      );
      return;
    }
    bulkLive.forEach((id) => {
      const row = board.rows.find((entry) => entry.id === id);
      if (!row) return;
      dispatch({
        type: 'ims/decide',
        clientId: client.id,
        actor: actor(),
        decision: {
          direction: 'buyer',
          docRef: row.docRef,
          action: 'accept',
          note: 'Bulk accepted — in books and in 2B with no difference (§29.4 line 2885).',
        },
      });
    });
    toast(
      `${bulkLive.length} row${bulkLive.length === 1 ? '' : 's'} accepted in IMS · ${
        bulk.refused.length
      } refused by the gate.`,
      'success',
    );
  };

  const openBook = (row: DispositionRow) => {
    setErrors([]);
    setBook({
      row,
      form: { ledgerName: purchaseLedgerName(dataset), date: row.docDate },
    });
  };

  const saveBook = () => {
    if (!book) return;
    const row = book.row;
    const form = book.form;
    const taxable = round2(row.taxable2b ?? 0);
    const heads = row.tax2b ?? {};
    const igst = round2(heads.IGST ?? 0);
    const cgst = round2(heads.CGST ?? 0);
    const sgst = round2(heads.SGST ?? 0);
    const cess = round2(heads.CESS ?? 0);
    const found: string[] = [];
    if (!form.ledgerName.trim()) found.push('Name the ledger the bill is booked to.');
    if (taxable <= 0) found.push('The 2B row has no taxable value to book.');
    if (!form.date) found.push('Give the bill date.');
    if (!mayPost) found.push('Creating the bill needs an operator holding voucher.post.');
    if (found.length) {
      setErrors(found);
      return;
    }
    const stamp = nowISO();
    // The bill takes the supplier's own invoice number, not the next number in the purchase register.
    // §29.2 matches a 2B row to a voucher on (GSTIN, normalised document number), so a system number
    // here would book the bill and still leave the row parked in bucket 4 forever — the operator would
    // see the same credit twice, once as unrecorded and once as in books-not-2B. A purchase voucher in
    // this app carries the bill number as its number (VoucherEntry lets it be typed), so this is the
    // same entry the operator would make by hand, just prefilled. If that number is already live in the
    // register the supplier's numbering cannot be reused, and the sequence takes over with a warning.
    const supplierNumber =
      row.source === '2b'
        ? (dataset.gstr2b.find(
            (entry) =>
              `${entry.supplierGstin.toUpperCase()}/${normaliseDocNumber(entry.invoiceNumber)}` === row.docRef,
          )?.invoiceNumber ?? '')
        : '';
    const numberTaken = dataset.vouchers.some(
      (entry) =>
        !entry.deleted &&
        entry.type === 'purchase' &&
        supplierNumber !== '' &&
        normaliseDocNumber(entry.number) === normaliseDocNumber(supplierNumber),
    );
    const voucherNumber =
      supplierNumber && !numberTaken
        ? supplierNumber
        : nextVoucherNumber(
            dataset.vouchers.filter((entry) => !entry.deleted),
            'purchase',
            form.date,
          );
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: voucherNumber,
      type: 'purchase',
      date: form.date,
      partyName: row.supplierName,
      partyGstin: row.supplierGstin,
      narration: `Booked from GSTR-2B ${row.docRef} · ${row.supplierName} · ${formatDate(row.docDate)}`,
      lines: [{ ledgerName: form.ledgerName.trim(), taxable, gstRate: slabFor(igst + cgst + sgst, taxable) }],
      subtotal: taxable,
      cgst,
      sgst,
      igst,
      total: round2(taxable + igst + cgst + sgst + cess),
      createdAt: stamp,
      status: 'posted',
      postedAt: stamp,
    };
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
      actor: actor(),
    });
    dispatch({
      type: 'itc/decide',
      clientId: client.id,
      actor: actor(),
      decision: {
        period,
        docRef: row.docRef,
        bucket: 'matched',
        actionTaken: `Purchase bill ${voucher.number} booked from the 2B row (§29.2 bucket 4).`,
        toleranceUsed: tolerance,
      },
    });
    toast(
      `${voucher.number} posted · ${formatINR(taxable)} to ${form.ledgerName.trim()}. The row moves to bucket 1 on the next read.`,
      'success',
    );
    if (cess > 0) {
      toast(
        `That 2B row also carries ${formatINR(cess)} of cess. A voucher has no cess column — add it as a separate line on the bill.`,
        'default',
      );
    }
    if (!supplierNumber || numberTaken) {
      toast(
        supplierNumber
          ? `Bill number ${supplierNumber} is already used in the purchase register, so the entry took the register's next number. It will not tie to the 2B row until you correct one of the two.`
          : 'The 2B row carries no readable invoice number, so the bill took the register sequence and will not tie to the 2B row.',
        'default',
      );
    }
    setBook(null);
    setErrors([]);
  };

  const postReversal = (draftIndex: number) => {
    const draft = drafts[draftIndex];
    if (!draft) return;
    if (!mayPost) {
      toast('Posting the reversal needs an operator holding voucher.post.', 'error');
      return;
    }
    const lines = draft.journals.flatMap((journal) => [
      { ledgerName: journal.debitLedger, taxable: journal.amount, gstRate: 0 },
      { ledgerName: journal.creditLedger, taxable: journal.amount, gstRate: 0 },
    ]);
    if (!lines.length) {
      toast('That draft has no amount to post.', 'default');
      return;
    }
    const stamp = nowISO();
    const amount = round2(draft.journals.reduce((sum, journal) => sum + journal.amount, 0));
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(
        dataset.vouchers.filter((entry) => !entry.deleted),
        'journal',
        draft.to,
      ),
      type: 'journal',
      date: draft.to,
      partyName: draft.label,
      narration: draft.journals[0]?.narration ?? `${draft.rule} ITC reversal · ${draft.period}`,
      lines,
      subtotal: amount,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: amount,
      createdAt: stamp,
      status: 'posted',
      postedAt: stamp,
    };
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
      actor: actor(),
    });
    // §29.3 wants the journal tied back to the rows it reversed, so the disposition records it.
    board.rows
      .filter((row) => row.reversalRule === draft.rule)
      .forEach((row) => {
        dispatch({
          type: 'itc/decide',
          clientId: client.id,
          actor: actor(),
          decision: {
            period,
            docRef: row.docRef,
            bucket: row.bucket,
            actionTaken: `Reversal ${draft.rule} posted as ${voucher.number} (${draft.gstr9Table}).`,
            journalId: voucher.id,
            toleranceUsed: tolerance,
          },
        });
      });
    toast(
      `${voucher.number} posted · ${formatINR(amount)} on ${draft.rule} → ${draft.gstr9Table}.`,
      'success',
    );
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §29 Input tax credit · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">ITC workbench</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Field label="Return period" htmlFor="itc-period">
            <Select
              id="itc-period"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
              className="h-10 w-40 text-sm"
            >
              {periodOptions.map((month) => (
                <option key={month} value={month}>
                  {formatMonth(month)}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="ghost" onClick={exportCsv}>
            <Download className="mr-1 size-4" aria-hidden />
            CSV
          </Button>
          <Button variant="secondary" onClick={acceptAll}>
            <BadgeCheck className="mr-1 size-4" aria-hidden />
            Bulk accept ({bulkLive.length})
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Claimable this period"
          value={formatINR(board.itcClaimable)}
          note={`${formatINR(claimableHeadsTotal)} at the Rule 36(4) ceiling of min(books, 2B)`}
        />
        <KpiCard
          label="ITC at risk"
          value={formatINR(board.itcAtRisk)}
          note="buckets 3 + 9 + the expiring portion of 2 (TC-324)"
        />
        <KpiCard
          label="Blocked by the ceiling"
          value={formatINR(blockedTotal)}
          note="claimed in books, not in the statement"
        />
        <KpiCard
          label="Awaiting a decision"
          value={String(undecided)}
          note={`${decisions.length} decided in ${formatMonth(period)}`}
        />
      </div>

      <div className="flex flex-wrap items-start gap-3">
        <p
          className={cn(
            'flex-1 rounded-sm border p-3 text-sm',
            board.tie.ties
              ? 'border-border bg-muted/40 text-muted-foreground'
              : 'border-red-300 bg-red-50 text-red-900',
          )}
        >
          <span className="mr-1 inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em]">
            {board.tie.ties ? <ShieldCheck className="size-3.5" aria-hidden /> : <TriangleAlert className="size-3.5" aria-hidden />}
            Tie to the statement
          </span>
          {board.tie.ties
            ? `Bucket totals tie to GSTR-2B's own figures — ${formatINR(board.tie.rowTaxable)} taxable, ${formatINR(board.tie.rowTax)} tax.`
            : `The buckets do not tie: the statement says ${formatINR(board.tie.fileTaxable)} taxable and ${formatINR(board.tie.fileTax)} tax, the board adds to ${formatINR(board.tie.rowTaxable)} and ${formatINR(board.tie.rowTax)}. Nothing should be filed until the difference is explained.`}
        </p>
        <p className="rounded-sm border border-border bg-muted/40 p-3 text-xs text-muted-foreground sm:max-w-[22rem]">
          {dataset.gstr2b.length
            ? `The 2B slice holds ${dataset.gstr2b.length} row${dataset.gstr2b.length === 1 ? '' : 's'}; import the portal JSON or CSV on the GST returns screen to replace it. In this workspace the rows are a seeded extract, not filed data.`
            : 'No GSTR-2B rows in this workspace yet. Import the statement on the GST returns screen (P-125) — until then every book-side line is bucket 3.'}
        </p>
      </div>

      {/* Controls */}
      <div className="grid gap-3 rounded-sm border border-border bg-card p-3 lg:grid-cols-[repeat(3,minmax(0,1fr))]">
        <Field label="Value tolerance" hint="§29.2 line 2857: paisa-exact, or ₹1 for rounding-drift suppliers. Using ₹1 is recorded on every decision.">
          <SegmentedControl
            ariaLabel="Matching value tolerance"
            value={tolerance}
            onChange={(id) => setTolerance(id as 'paisa' | 'one_rupee')}
            items={[
              { id: 'paisa', label: 'Paisa-exact' },
              { id: 'one_rupee', label: '₹1 tolerance' },
            ]}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Expiring window" htmlFor="itc-expiring" hint="days before the wall that counts as expiring">
            <Input
              id="itc-expiring"
              type="number"
              min={1}
              value={expiringDays}
              onChange={(event) => setExpiringDays(event.target.value)}
              className="h-10"
            />
          </Field>
          <Field label="Reconciled as of" htmlFor="itc-asof">
            <Input
              id="itc-asof"
              type="date"
              value={asOf}
              onChange={(event) => setAsOf(event.target.value)}
              className="h-10"
            />
          </Field>
        </div>
        <Field label="GSTR-9 filed on" htmlFor="itc-9filed" hint="the s.16(4) wall is 30 November after the FY, or this date if earlier">
          <Input
            id="itc-9filed"
            type="date"
            value={gstr9FiledOn}
            onChange={(event) => setGstr9FiledOn(event.target.value)}
            className="h-10"
          />
        </Field>
      </div>

      <Tabs
        ariaLabel="ITC workbench panels"
        value={panel}
        onChange={(id) => setPanel(id as PanelId)}
        items={[
          { id: 'board', label: 'Nine dispositions', count: board.rows.length },
          { id: 'ims', label: 'IMS consent', count: readImsDecisions(dataset).length },
          { id: 'reversals', label: 'Reversal drafts', count: drafts.length },
          { id: 'log', label: 'Decision log', count: (dataset.itcDecisions ?? []).length },
        ]}
      />

      {panel === 'board' ? (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <button
              type="button"
              onClick={() => setBucketFilter('all')}
              className={cn(
                'rounded-sm border p-3 text-left transition',
                bucketFilter === 'all' ? 'border-foreground bg-muted' : 'border-border bg-card hover:bg-muted/60',
              )}
            >
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                All rows
              </p>
              <p className="mt-1 font-mono text-lg tabular-nums">{board.rows.length}</p>
              <p className="text-xs text-muted-foreground">
                {formatINR(board.rows.reduce((sum, row) => sum + row.taxTotal, 0))} of tax across the period
              </p>
            </button>
            {DISPOSITIONS.map((meta) => {
              const totals = board.buckets[meta.bucket];
              const decided = decisions.filter((row) => row.bucket === meta.bucket).length;
              return (
                <button
                  key={meta.bucket}
                  type="button"
                  onClick={() => setBucketFilter(meta.bucket)}
                  className={cn(
                    'rounded-sm border p-3 text-left transition',
                    bucketFilter === meta.bucket
                      ? 'border-foreground bg-muted'
                      : 'border-border bg-card hover:bg-muted/60',
                  )}
                >
                  <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                    <span className={cn('rounded-sm px-1.5 py-0.5', BUCKET_TONE[meta.bucket])}>
                      {meta.number}
                    </span>
                    {meta.docName}
                  </p>
                  <p className="mt-1 font-mono text-lg tabular-nums">
                    {totals.count}
                    <span className="ml-2 text-sm text-muted-foreground">{formatINR(totals.tax)}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {meta.claimable ? 'claimable' : 'not claimable'} · {decided} decided ·{' '}
                    {totals.count - decided} waiting
                  </p>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search document, supplier, GSTIN, voucher…"
              className="h-10 w-72 text-sm"
              aria-label="Search dispositions"
            />
            <p className="text-xs text-muted-foreground">{visible.length} of {board.rows.length} rows</p>
            {bucketFilter !== 'all' ? (
              <Button variant="ghost" size="sm" onClick={() => setBucketFilter('all')}>
                Clear bucket
              </Button>
            ) : null}
          </div>

          {visible.length ? (
            <div className="overflow-x-auto rounded-sm border border-border">
              <Table minWidth={1500}>
                <THead>
                  <Tr>
                    <Th>#</Th>
                    <Th>Disposition</Th>
                    <Th>Document</Th>
                    <Th>Supplier</Th>
                    <Th>Section</Th>
                    <Th align="right">2B value</Th>
                    <Th align="right">Books value</Th>
                    <Th align="right">Difference</Th>
                    <Th align="right">Claimable</Th>
                    <Th align="right">At risk</Th>
                    <Th>Owner</Th>
                    <Th align="right">Wall</Th>
                    <Th>IMS</Th>
                    <Th>Reversal</Th>
                    <Th>Decided</Th>
                    <Th align="right">Act</Th>
                  </Tr>
                </THead>
                <tbody>
                  {visible.map((row) => {
                    const meta = dispositionMeta(row.bucket);
                    const imsStatus = row.imsStatus ?? imsStatusFor(dataset, 'buyer', row.docRef);
                    const isDecided = decidedDocs.has(row.docRef);
                    return (
                      <Tr key={row.id}>
                        <Td mono className="text-muted-foreground">{row.bucketNumber}</Td>
                        <Td>
                          <span className={cn('rounded-sm px-1.5 py-0.5 text-[11px]', BUCKET_TONE[row.bucket])}>
                            {meta.docName}
                          </span>
                          <p className="mt-1 max-w-[16rem] text-[11px] text-muted-foreground">{row.note}</p>
                        </Td>
                        <Td>
                          <p className="font-mono text-xs">{row.docRef}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {row.docType} · {formatDate(row.docDate)}
                            {row.matchedVoucherNumber ? ` · ${row.matchedVoucherNumber}` : ''}
                          </p>
                        </Td>
                        <Td>
                          <p className="text-xs">{row.supplierName}</p>
                          <p className="font-mono text-[11px] text-muted-foreground">{row.supplierGstin}</p>
                        </Td>
                        <Td className="font-mono text-xs">{row.sourceSection}</Td>
                        <Td align="right" mono>{row.taxable2b === null ? '—' : formatINR(row.taxable2b)}</Td>
                        <Td align="right" mono>{row.taxableBooks === null ? '—' : formatINR(row.taxableBooks)}</Td>
                        <Td align="right" mono className={row.difference ? 'text-amber-700' : ''}>
                          {row.difference ? formatINR(row.difference) : '—'}
                        </Td>
                        <Td align="right" mono className={row.claimable ? 'text-emerald-700' : 'text-muted-foreground'}>
                          {row.claimable ? formatINR(row.claimable) : 'nil'}
                        </Td>
                        <Td align="right" mono className={row.atRisk ? 'text-red-700' : ''}>
                          {row.atRisk ? formatINR(row.atRisk) : '—'}
                        </Td>
                        <Td>
                          <p className="text-xs">{row.owner}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {row.ownerSource === 'decision' ? 'from the decision' : 'default role'}
                          </p>
                        </Td>
                        <Td align="right" mono>
                          <p className={WALL_TONE(row.daysToWall, row.expiring)}>{row.daysToWall} d</p>
                          <p className="text-[11px] text-muted-foreground">{formatDate(row.wall)}</p>
                        </Td>
                        <Td>
                          <span className="text-[11px]" title={IMS_STATUS_LABEL[imsStatus].meaning}>
                            {IMS_STATUS_LABEL[imsStatus].label}
                          </span>
                        </Td>
                        <Td className="font-mono text-[11px]">
                          {row.reversalRule ? (
                            <>
                              <p>{row.reversalRule}</p>
                              <p className="text-muted-foreground">
                                {row.reversedAmount ? formatINR(row.reversedAmount) : 'not posted'}
                              </p>
                            </>
                          ) : (
                            '—'
                          )}
                        </Td>
                        <Td>
                          {isDecided ? (
                            <p className="text-[11px] text-muted-foreground">
                              {row.decidedBy ?? 'decided'}
                              <br />
                              {row.decidedAt ? formatDateTime(row.decidedAt) : ''}
                            </p>
                          ) : (
                            <span className="text-[11px] text-amber-700">waiting</span>
                          )}
                        </Td>
                        <Td align="right">
                          <div className="flex justify-end gap-1">
                            {row.bucket === 'in_2b_not_books' ? (
                              <Button size="sm" variant="secondary" onClick={() => openBook(row)}>
                                <ReceiptText className="mr-1 size-3.5" aria-hidden />
                                Book bill
                              </Button>
                            ) : null}
                            <Button size="sm" variant="secondary" onClick={() => openIms(row)}>
                              <Gavel className="mr-1 size-3.5" aria-hidden />
                              IMS
                            </Button>
                            <Button size="sm" onClick={() => openDecide(row)} disabled={!mayDecide}>
                              Decide
                            </Button>
                          </div>
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            </div>
          ) : (
            <p className="rounded-sm border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
              {board.rows.length
                ? 'No row matches that bucket and search together.'
                : `Nothing was reconciled for ${formatMonth(period)}. Check the period, or import the statement on the GST returns screen.`}
            </p>
          )}

          {board.notes.length ? (
            <ul className="space-y-1 rounded-sm border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              {board.notes.map((note) => (
                <li key={note} className="flex gap-2">
                  <FileWarning className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="grid gap-3 rounded-sm border border-border bg-card p-3 lg:grid-cols-2">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                §29.2 bucket 8 · Rule 42/43 inputs
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                The pro-rata reversal needs the credit that cannot be attributed and the turnover split.
                Nothing here is inferred from the ledger: until these are typed in, bucket 8 shows the
                rows and posts no journal (§25.5 line 2538).
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <Field label="Common IGST" htmlFor="itc-c-igst">
                  <Input id="itc-c-igst" type="number" value={commonIgst} onChange={(event) => setCommonIgst(event.target.value)} className="h-9" />
                </Field>
                <Field label="Common CGST" htmlFor="itc-c-cgst">
                  <Input id="itc-c-cgst" type="number" value={commonCgst} onChange={(event) => setCommonCgst(event.target.value)} className="h-9" />
                </Field>
                <Field label="Common SGST" htmlFor="itc-c-sgst">
                  <Input id="itc-c-sgst" type="number" value={commonSgst} onChange={(event) => setCommonSgst(event.target.value)} className="h-9" />
                </Field>
                <Field label="Exempt turnover" htmlFor="itc-exempt">
                  <Input id="itc-exempt" type="number" value={exemptTurnover} onChange={(event) => setExemptTurnover(event.target.value)} className="h-9" />
                </Field>
                <Field label="Total turnover" htmlFor="itc-total">
                  <Input id="itc-total" type="number" value={totalTurnover} onChange={(event) => setTotalTurnover(event.target.value)} className="h-9" />
                </Field>
              </div>
            </div>
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                The Rule 36(4) ceiling
              </p>
              <Table>
                <THead>
                  <Tr>
                    <Th>Head</Th>
                    <Th align="right">Books</Th>
                    <Th align="right">2B</Th>
                    <Th align="right">Claimable</Th>
                    <Th align="right">Blocked</Th>
                  </Tr>
                </THead>
                <tbody>
                  {(['IGST', 'CGST', 'SGST', 'UTGST', 'CESS'] as const).map((head) => (
                    <Tr key={head}>
                      <Td className="font-mono text-xs">{head}</Td>
                      <Td align="right" mono>{formatINR(board.ceiling.books[head] ?? 0)}</Td>
                      <Td align="right" mono>{formatINR(board.ceiling.file2b[head] ?? 0)}</Td>
                      <Td align="right" mono className="text-emerald-700">{formatINR(board.ceiling.claimable[head] ?? 0)}</Td>
                      <Td align="right" mono className="text-red-700">{formatINR(board.ceiling.blocked[head] ?? 0)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <p className="mt-1 text-[11px] text-muted-foreground">
                The claimable column is min(books, 2B) as a hard line — the board does not let a client
                claim first and reconcile later.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {panel === 'ims' ? (
        <div className="space-y-4">
          <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
            IMS is the consent layer, not a second reconciliation: a document has to be agreed by both
            sides before the credit is anybody's. The state machine in §29.4 line 2884 is enforced here
            and in the store, so an accepted document cannot simply be re-rejected — it goes through the
            amendment path the panel names. Decisions on your own side are visible to the other side of
            the same firm, which is why a reject needs a sentence and not a shrug.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {(['pending', 'accepted', 'partly', 'rejected', 'held', 'overridden_by_law'] as ImsStatus[])
              .slice(0, 4)
              .map((status) => {
                const count = board.rows.filter(
                  (row) => (row.imsStatus ?? imsStatusFor(dataset, 'buyer', row.docRef)) === status,
                ).length;
                return (
                  <KpiCard
                    key={status}
                    label={IMS_STATUS_LABEL[status].label}
                    value={String(count)}
                    note={IMS_STATUS_LABEL[status].meaning}
                  />
                );
              })}
          </div>
          <div className="overflow-x-auto rounded-sm border border-border">
            <Table minWidth={1050}>
              <THead>
                <Tr>
                  <Th>Document</Th>
                  <Th>Supplier</Th>
                  <Th align="right">Value in 2B</Th>
                  <Th>Buyer side</Th>
                  <Th>Supplier side</Th>
                  <Th>Legal next move</Th>
                  <Th>Amendment route</Th>
                  <Th align="right">Act</Th>
                </Tr>
              </THead>
              <tbody>
                {board.rows.map((row) => {
                  const buyer = imsStatusFor(dataset, 'buyer', row.docRef);
                  const supplier = imsStatusFor(dataset, 'supplier', row.docRef);
                  // Whether the period's GSTR-1 is actually filed is a fact the workspace holds, not a
                  // guess: the filing stamp the returns screen writes is what decides the amendment route.
                  const filed = Boolean(
                    dataset.gstFilings.find((entry) => entry.period === period)?.gstr1?.filedAt,
                  );
                  const route = amendmentDirection({
                    status: buyer,
                    periodFiledGstr1: filed,
                    insideGstr1aWindow: insideGstr1aWindow(period, asOf),
                  });
                  return (
                    <Tr key={row.id}>
                      <Td>
                        <p className="font-mono text-xs">{row.docRef}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {dispositionMeta(row.bucket).docName} · {formatDate(row.docDate)}
                        </p>
                      </Td>
                      <Td className="text-xs">{row.supplierName}</Td>
                      <Td align="right" mono>{row.taxable2b === null ? '—' : formatINR(row.taxable2b)}</Td>
                      <Td>
                        <span
                          className="text-[11px]"
                          title={`${IMS_STATUS_LABEL[buyer].meaning} · ${IMS_STATUS_LABEL[buyer].source}`}
                        >
                          {IMS_STATUS_LABEL[buyer].label}
                        </span>
                      </Td>
                      <Td className="text-[11px]">{IMS_STATUS_LABEL[supplier].label}</Td>
                      <Td className="text-[11px] text-muted-foreground">
                        {IMS_TRANSITIONS[buyer].map((next) => IMS_STATUS_LABEL[next].label).join(', ')}
                      </Td>
                      <Td className="text-[11px] text-muted-foreground" title={route.reason}>
                        {route.target === 'none' ? 'nothing to amend' : route.target}
                      </Td>
                      <Td align="right">
                        <Button size="sm" variant="secondary" onClick={() => openIms(row)} disabled={!mayDecide}>
                          <Gavel className="mr-1 size-3.5" aria-hidden />
                          Decide
                        </Button>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
          {board.rows.length ? null : (
            <p className="text-sm text-muted-foreground">No document in this period to take consent on.</p>
          )}
          <div className="rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Bulk accept gate · §29.4 line 2885
            </p>
            <p className="mt-1 text-sm">
              {bulk.ids.length} row{bulk.ids.length === 1 ? '' : 's'} eligible ·{' '}
              {bulkLive.length} not yet accepted · {bulk.refused.length} refused
            </p>
            {bulk.refused.length ? (
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {bulk.refused.slice(0, 8).map((entry) => {
                  const row = board.rows.find((item) => item.id === entry.id);
                  return (
                    <li key={entry.id} className="flex gap-2">
                      <BookX className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span>{row ? `${row.docRef} — ${entry.reason}` : entry.reason}</span>
                    </li>
                  );
                })}
                {bulk.refused.length > 8 ? (
                  <li className="text-muted-foreground">…and {bulk.refused.length - 8} more.</li>
                ) : null}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}

      {panel === 'reversals' ? (
        <div className="space-y-4">
          <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
            One draft per rule, because GSTR-9 Table 7 is read per rule — 7H was withdrawn from FY
            2024-25, so a single dumped figure is not a return (§29.3 line 2869). Each draft shows the
            formula and the inputs it was computed from, and posting it writes an ordinary journal
            voucher you can alter or delete from the day book like any other entry.
          </p>
          {drafts.length ? (
            drafts.map((draft, index) => (
              <div key={draft.id} className="rounded-sm border border-border bg-card p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                      <Scale className="size-3.5" aria-hidden />
                      {draft.rule} · {draft.label}
                    </p>
                    <p className="mt-1 font-mono text-2xl tabular-nums">{formatINR(draft.total)}</p>
                    <p className="text-xs text-muted-foreground">
                      GSTR-9 {draft.gstr9Table} · 3B {draft.gstr3bSection}
                      {draft.reclaimTable ? ` · reclaim in ${draft.reclaimTable}` : ''}
                      {draft.reclaimEvidence ? ` · reclaim evidence: ${draft.reclaimEvidence}` : ''}
                    </p>
                  </div>
                  <Button onClick={() => postReversal(index)} disabled={!mayPost}>
                    <Play className="mr-1 size-4" aria-hidden />
                    Post the journal
                  </Button>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{draft.formula}</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {draft.inputs.map((entry) => (
                    <p key={entry.label} className="rounded-sm bg-muted/50 p-2 text-[11px]">
                      <span className="text-muted-foreground">{entry.label}</span>
                      <span className="ml-1 font-mono">{entry.value}</span>
                    </p>
                  ))}
                </div>
                <div className="mt-2 overflow-x-auto">
                  <Table minWidth={620}>
                    <THead>
                      <Tr>
                        <Th>Head</Th>
                        <Th>Debit</Th>
                        <Th>Credit</Th>
                        <Th align="right">Amount</Th>
                      </Tr>
                    </THead>
                    <tbody>
                      {draft.journals.map((journal) => (
                        <Tr key={journal.key}>
                          <Td className="font-mono text-xs">{journal.head}</Td>
                          <Td className="text-xs">{journal.debitLedger}</Td>
                          <Td className="text-xs">{journal.creditLedger}</Td>
                          <Td align="right" mono>{formatINR(journal.amount)}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Built from {draft.voucherNumbers.length} voucher
                  {draft.voucherNumbers.length === 1 ? '' : 's'}
                  {draft.voucherNumbers.length ? `: ${draft.voucherNumbers.slice(0, 10).join(', ')}` : ''}
                  {draft.voucherNumbers.length > 10 ? ' …' : ''}
                </p>
              </div>
            ))
          ) : (
            <p className="rounded-sm border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
              No reversal the reconciliation asks for in {formatMonth(period)}. Rule 42/43 needs the
              common-credit and turnover inputs on the dispositions tab; section 17(5) needs a ledger
              that the blocked-credit list recognises.
            </p>
          )}
          {board.proRata.required ? (
            <div className="grid gap-3 sm:grid-cols-4">
              <KpiCard label="Pro-rata required" value={formatINR(board.proRata.required)} note="Rules 42/43 for the period" />
              <KpiCard label="Attributed" value={formatINR(board.proRata.assigned)} note="to taxable use" />
              <KpiCard label="Reversed" value={formatINR(board.proRata.partial)} note="to exempt or non-business" />
              <KpiCard
                label="Unallocated"
                value={formatINR(board.proRata.unallocated)}
                note={board.proRata.unallocated > 0 ? 'the engine could not place this — it is not silently claimed' : 'nothing left over'}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {panel === 'log' ? (
        <DecisionLog dataset={dataset} period={period} />
      ) : null}

      {/* Decide dialog */}
      <Dialog
        open={Boolean(decide)}
        onClose={() => setDecide(null)}
        title="Record the disposition"
        description={
          decide
            ? `${decide.row.docRef} · ${decide.row.supplierName} · ${formatINR(decide.row.taxTotal)} of tax. §39.1 keeps one row per document per period, with who decided and when.`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDecide(null)}>
              Cancel
            </Button>
            <Button onClick={saveDecision}>Record decision</Button>
          </>
        }
      >
        {decide ? (
          <div className="space-y-3">
            <Field label="Disposition" hint="The bucket the row sits in today can be changed here — the earlier decision stays in the history.">
              <Select
                value={decide.form.bucket}
                onChange={(event) =>
                  setDecide({
                    ...decide,
                    form: { ...decide.form, bucket: event.target.value as DispositionBucket },
                  })
                }
              >
                {DISPOSITIONS.map((meta) => (
                  <option key={meta.bucket} value={meta.bucket}>
                    {meta.number} · {meta.docName} — {meta.meaning}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="rounded-sm bg-muted/50 p-2 text-[11px] text-muted-foreground">
              {dispositionMeta(decide.form.bucket).action} · default: {dispositionMeta(decide.form.bucket).defaultDisposition}
            </p>
            <Field label="What was done" htmlFor="itc-action" hint="One line, in the words you would use in front of an officer.">
              <Input
                id="itc-action"
                value={decide.form.actionTaken}
                onChange={(event) =>
                  setDecide({ ...decide, form: { ...decide.form, actionTaken: event.target.value } })
                }
              />
            </Field>
            {decide.form.bucket === 'time_barred' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Approved by" htmlFor="itc-approver" hint="bucket 9 expires explicitly, never silently (§29.2 line 2868)">
                  <Input
                    id="itc-approver"
                    value={decide.form.overrideApprover}
                    onChange={(event) =>
                      setDecide({ ...decide, form: { ...decide.form, overrideApprover: event.target.value } })
                    }
                  />
                </Field>
                <Field label="Why the credit is being written off" htmlFor="itc-reason">
                  <Input
                    id="itc-reason"
                    value={decide.form.overrideReason}
                    onChange={(event) =>
                      setDecide({ ...decide, form: { ...decide.form, overrideReason: event.target.value } })
                    }
                  />
                </Field>
              </div>
            ) : null}
            <p className="text-[11px] text-muted-foreground">
              Matching ran at {tolerance === 'one_rupee' ? 'a ₹1 value tolerance' : 'paisa-exact matching'}, and
              that choice is recorded on the decision.
            </p>
            {errors.length ? <ErrorList errors={errors} /> : null}
          </div>
        ) : null}
      </Dialog>

      {/* IMS dialog */}
      <Dialog
        open={Boolean(ims)}
        onClose={() => setIms(null)}
        title="IMS consent decision"
        description={
          ims
            ? `${ims.row.docRef} · ${ims.row.supplierName}. §29.4 keeps a consent record on each side of the ledger, so this says what your side agreed to.`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setIms(null)}>
              Cancel
            </Button>
            <Button onClick={saveIms}>Record consent</Button>
          </>
        }
      >
        {ims ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Which side is deciding" hint="a firm with both GSTINs in the workspace sees both queues">
                <SegmentedControl
                  ariaLabel="IMS direction"
                  value={ims.form.direction}
                  onChange={(id) =>
                    setIms({ ...ims, form: { ...ims.form, direction: id as 'buyer' | 'supplier' } })
                  }
                  items={[
                    { id: 'buyer', label: 'Buyer' },
                    { id: 'supplier', label: 'Supplier' },
                  ]}
                />
              </Field>
              <Field label="Action">
                <SegmentedControl
                  ariaLabel="IMS action"
                  value={ims.form.action}
                  onChange={(id) => setIms({ ...ims, form: { ...ims.form, action: id as ImsForm['action'] } })}
                  items={[
                    { id: 'accept', label: 'Accept' },
                    { id: 'partly', label: 'Partly' },
                    { id: 'reject', label: 'Reject' },
                    { id: 'hold', label: 'Hold' },
                  ]}
                />
              </Field>
            </div>
            <p className="rounded-sm bg-muted/50 p-2 text-[11px] text-muted-foreground">
              Current state on the {ims.form.direction} side:{' '}
              {IMS_STATUS_LABEL[imsStatusFor(dataset, ims.form.direction, ims.row.docRef)].label}. Allowed next:{' '}
              {IMS_TRANSITIONS[imsStatusFor(dataset, ims.form.direction, ims.row.docRef)]
                .map((next) => IMS_STATUS_LABEL[next].label)
                .join(', ') || 'nothing — the document is closed on this side.'}
            </p>
            {ims.form.action === 'partly' ? (
              <Field label="Value accepted" htmlFor="ims-value" hint="creates two ledgers of evidence: ours and theirs (§29.4 line 2887)">
                <Input
                  id="ims-value"
                  type="number"
                  value={ims.form.valueAccepted}
                  onChange={(event) =>
                    setIms({ ...ims, form: { ...ims.form, valueAccepted: event.target.value } })
                  }
                />
              </Field>
            ) : null}
            {ims.form.action === 'reject' ? (
              <Field label="Reason code" htmlFor="ims-reason" hint="mandatory alongside the free text (§29.4 line 2886)">
                <Select
                  id="ims-reason"
                  value={ims.form.reasonCode}
                  onChange={(event) =>
                    setIms({ ...ims, form: { ...ims.form, reasonCode: event.target.value } })
                  }
                >
                  <option value="">Choose a reason…</option>
                  {IMS_REJECT_REASONS.map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.code} — {entry.label}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Note" htmlFor="ims-note" hint="the other side of the same firm reads this line">
              <Input
                id="ims-note"
                value={ims.form.note}
                onChange={(event) => setIms({ ...ims, form: { ...ims.form, note: event.target.value } })}
              />
            </Field>
            <OverriddenCheck row={ims.row} />
            {errors.length ? <ErrorList errors={errors} /> : null}
          </div>
        ) : null}
      </Dialog>

      {/* Book-from-2B dialog */}
      <Dialog
        open={Boolean(book)}
        onClose={() => setBook(null)}
        title="Book the bill the statement knows about"
        description={
          book
            ? `${book.row.docRef} from ${book.row.supplierName} is in GSTR-2B and not in the books. This prefills the purchase bill; nothing is posted until you press save, and the save is yours (§29.2 bucket 4).`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setBook(null)}>
              Cancel
            </Button>
            <Button onClick={saveBook} disabled={!mayPost}>
              Post the bill
            </Button>
          </>
        }
      >
        {book ? (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Bill date" htmlFor="book-date">
                <Input
                  id="book-date"
                  type="date"
                  value={book.form.date}
                  onChange={(event) => setBook({ ...book, form: { ...book.form, date: event.target.value } })}
                />
              </Field>
              <Field label="Book to ledger" htmlFor="book-ledger" hint="the same purchase account the day book uses">
                <Input
                  id="book-ledger"
                  value={book.form.ledgerName}
                  onChange={(event) =>
                    setBook({ ...book, form: { ...book.form, ledgerName: event.target.value } })
                  }
                />
              </Field>
            </div>
            <Table>
              <THead>
                <Tr>
                  <Th>From the statement</Th>
                  <Th align="right">Amount</Th>
                </Tr>
              </THead>
              <tbody>
                <Tr>
                  <Td className="text-xs">Taxable value</Td>
                  <Td align="right" mono>{formatINR(book.row.taxable2b ?? 0)}</Td>
                </Tr>
                <Tr>
                  <Td className="text-xs">IGST</Td>
                  <Td align="right" mono>{formatINR(book.row.tax2b?.IGST ?? 0)}</Td>
                </Tr>
                <Tr>
                  <Td className="text-xs">CGST</Td>
                  <Td align="right" mono>{formatINR(book.row.tax2b?.CGST ?? 0)}</Td>
                </Tr>
                <Tr>
                  <Td className="text-xs">SGST</Td>
                  <Td align="right" mono>{formatINR(book.row.tax2b?.SGST ?? 0)}</Td>
                </Tr>
                {book.row.tax2b?.CESS ? (
                  <Tr>
                    <Td className="text-xs">Cess — no column on a voucher, add it as a line</Td>
                    <Td align="right" mono className="text-amber-700">{formatINR(book.row.tax2b.CESS)}</Td>
                  </Tr>
                ) : null}
                <Tr>
                  <Td className="text-xs">Invoice total</Td>
                  <Td align="right" mono>
                    {formatINR(round2((book.row.taxable2b ?? 0) + sumHeads(book.row.tax2b ?? {})))}
                  </Td>
                </Tr>
              </tbody>
            </Table>
            <p className="text-[11px] text-muted-foreground">
              The line carries the nearest slab to the statement's own rate. Alter the bill on the day
              book if the goods belong in stock rather than in {book.form.ledgerName || 'the purchase account'}.
            </p>
            {errors.length ? <ErrorList errors={errors} /> : null}
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}

function ErrorList({ errors }: { errors: string[] }) {
  return (
    <ul className="space-y-1 rounded-sm border border-red-300 bg-red-50 p-3 text-xs text-red-900">
      {errors.map((error) => (
        <li key={error}>{error}</li>
      ))}
    </ul>
  );
}

/** §29.4 line 2884's three tests, shown as a checklist rather than asserted by the software. */
function OverriddenCheck({ row }: { row: DispositionRow }) {
  const [held, setHeld] = useState(false);
  const [received, setReceived] = useState(false);
  const [paid, setPaid] = useState(false);
  const check = overriddenByLaw({
    validDocumentHeld: held,
    goodsReceived: received,
    taxPaidBySupplier: paid,
    reflectedIn2b: row.source === '2b',
  });
  return (
    <div className="rounded-sm border border-border bg-muted/40 p-2 text-[11px]">
      <p className="font-mono uppercase tracking-[0.18em] text-muted-foreground">
        Can this be overridden by law?
      </p>
      <label className="mt-1 flex items-center gap-2">
        <input type="checkbox" checked={held} onChange={(event) => setHeld(event.target.checked)} />
        Valid document held
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={received} onChange={(event) => setReceived(event.target.checked)} />
        Goods or services received
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={paid} onChange={(event) => setPaid(event.target.checked)} />
        Supplier has paid it and it shows in 2B
      </label>
      <p className={cn('mt-1', check.eligible ? 'text-emerald-700' : 'text-muted-foreground')}>
        {check.eligible
          ? 'All three hold, so the credit survives a supplier default and is claimed under section 16(2)(b) read with the rule — say so in the note.'
          : 'Not yet: all three must hold before the credit is claimed against the supplier default.'}
      </p>
    </div>
  );
}

function DecisionLog({
  dataset,
  period,
}: {
  dataset: ReturnType<typeof datasetFor>;
  period: string;
}) {
  const { toast } = useToast();
  const itc = readItcDecisions(dataset);
  const ims = readImsDecisions(dataset);
  const exportLog = () => {
    const lines = [
      'Kind,Period,Document,Direction,Bucket or action,Value accepted,Reason,Approved by,Decided by,Decided at,Action or note',
      ...itc.map((row) =>
        [
          'ITC',
          row.period,
          row.docRef,
          '',
          dispositionMeta(row.bucket).docName,
          '',
          row.overrideReason ?? '',
          row.overrideApprover ?? '',
          row.decidedBy,
          row.decidedAt,
          row.actionTaken,
        ]
          .map(cell)
          .join(','),
      ),
      ...ims.map((row) =>
        [
          'IMS',
          period,
          row.docRef,
          row.direction,
          row.action,
          row.valueAccepted?.toFixed(2) ?? '',
          row.reasonCode ?? '',
          '',
          row.decidedBy,
          row.decidedAt,
          row.note,
        ]
          .map(cell)
          .join(','),
      ),
    ];
    downloadText(`itc-decisions-${period}.csv`, `${lines.join('\n')}\n`, 'text/csv');
    toast(`${itc.length + ims.length} decisions exported — every period, not only ${period}.`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {itc.length} disposition decision{itc.length === 1 ? '' : 's'} and {ims.length} consent decision
          {ims.length === 1 ? '' : 's'} on record for this workspace, across every period. The rows are
          append-only: a changed mind is a new row, so the history of a document is still readable after
          the change log's 500-row window has moved past it.
        </p>
        <Button variant="ghost" onClick={exportLog}>
          <Download className="mr-1 size-4" aria-hidden />
          Log CSV
        </Button>
      </div>
      <div className="overflow-x-auto rounded-sm border border-border">
        <Table minWidth={1000}>
          <THead>
            <Tr>
              <Th>Kind</Th>
              <Th>Period</Th>
              <Th>Document</Th>
              <Th>Decision</Th>
              <Th>Detail</Th>
              <Th>By</Th>
              <Th>When</Th>
            </Tr>
          </THead>
          <tbody>
            {itc.map((row, index) => (
              <Tr key={`itc-${row.period}-${row.docRef}-${index}`}>
                <Td className="font-mono text-xs">ITC</Td>
                <Td className="font-mono text-xs">{row.period}</Td>
                <Td className="font-mono text-xs">{row.docRef}</Td>
                <Td>
                  <span className={cn('rounded-sm px-1.5 py-0.5 text-[11px]', BUCKET_TONE[row.bucket])}>
                    {dispositionMeta(row.bucket).docName}
                  </span>
                </Td>
                <Td className="text-[11px] text-muted-foreground">
                  {row.actionTaken}
                  {row.toleranceUsed === 'one_rupee' ? ' · ₹1 tolerance' : ''}
                  {row.journalId ? ' · reversal posted' : ''}
                  {row.overrideApprover ? ` · approved by ${row.overrideApprover}` : ''}
                </Td>
                <Td className="text-xs">{row.decidedBy}</Td>
                <Td className="font-mono text-[11px] text-muted-foreground">{formatDateTime(row.decidedAt)}</Td>
              </Tr>
            ))}
            {ims.map((row, index) => (
              <Tr key={`ims-${row.direction}-${row.docRef}-${index}`}>
                <Td className="font-mono text-xs">IMS</Td>
                <Td className="font-mono text-xs">{row.decidedAt.slice(0, 7)}</Td>
                <Td className="font-mono text-xs">{row.docRef}</Td>
                <Td className="text-xs">
                  {row.direction} · {row.action}
                </Td>
                <Td className="text-[11px] text-muted-foreground">
                  {row.note}
                  {row.reasonCode ? ` · ${row.reasonCode}` : ''}
                  {row.valueAccepted !== undefined ? ` · ${formatINR(row.valueAccepted)} accepted` : ''}
                </Td>
                <Td className="text-xs">{row.decidedBy}</Td>
                <Td className="font-mono text-[11px] text-muted-foreground">{formatDateTime(row.decidedAt)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
      {itc.length || ims.length ? null : (
        <p className="text-sm text-muted-foreground">
          Nothing has been decided yet. A decision on the dispositions tab writes one row here and one
          line in the audit trail.
        </p>
      )}
    </div>
  );
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function formatMonth(month: string): string {
  const [year, index] = month.split('-');
  const name = MONTH_NAMES[Number(index) - 1];
  return name ? `${name} ${year}` : month;
}

function periodBoundsFor(period: string): { from: ISODate; to: ISODate } {
  return periodBounds(period) ?? { from: `${period}-01`, to: `${period}-28` };
}
