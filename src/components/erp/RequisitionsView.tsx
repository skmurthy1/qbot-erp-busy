import {
  ArrowRightLeft,
  Ban,
  Check,
  ClipboardCheck,
  Download,
  Eye,
  Pencil,
  Plus,
  Send,
  Trash2,
  TriangleAlert,
  X,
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
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { flushCloudWithin } from '@/lib/cloudFlush';
import { formatDate, formatDateTime, nowISO } from '@/lib/date';
import { nextOrderNumber } from '@/lib/gst';
import { uid } from '@/lib/id';
import { formatINR, round2, toNumber } from '@/lib/money';
import {
  REQUISITION_STATUSES,
  canMoveRequisition,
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
} from '@/lib/requisitions';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { PurchaseRequisition, RequisitionLine, RequisitionStatus } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-054 — the purchase requisition register (parity P-054, §17.3).
 *
 * BUSY keeps the indent under Purchases and Tally keeps it in the purchase order cycle; both make
 * it its own document because it answers a question a purchase order cannot: who asked, why, by
 * when, and what did the manager say. This screen is that register — the queue a purchasing
 * manager works through, with the numbers that say what is stuck in it.
 *
 * What the screen deliberately does not do: it never moves a rupee or a unit. An indent has no
 * ledger effect, no stock effect and no place in a GST return. The only thing an approved indent
 * does here is become a purchase order, and that order is the document the books see. That is why
 * the convert button hands over to the Orders screen rather than opening a voucher.
 *
 * The other honesty limit worth stating on the page: approval is separated from raising. The
 * person who asked cannot be the person who says yes, so with a single-operator company the
 * approve buttons are lit but every decision on your own indent will be refused — and the screen
 * says so instead of pretending the control is working.
 */

const TONE_CLASS: Record<
  'muted' | 'warning' | 'primary' | 'danger' | 'success',
  string
> = {
  muted: 'bg-muted text-muted-foreground',
  warning: 'bg-amber-100 text-amber-900',
  primary: 'bg-sky-100 text-sky-900',
  danger: 'bg-red-100 text-red-900',
  success: 'bg-emerald-100 text-emerald-900',
};

type Filter = 'all' | RequisitionStatus;

/** A line as the form holds it: everything a text input gives back, before conversion. */
interface LineDraft {
  id: string;
  stockItemId: string;
  description: string;
  quantity: string;
  unit: string;
  estRate: string;
  note: string;
}

interface IndentDraft {
  id: string;
  /** Empty on a new indent — the store issues the number, so the screen never invents one. */
  number: string;
  date: ISODate;
  raisedBy: string;
  department: string;
  requiredBy: string;
  reason: string;
  supplierSuggestion: string;
  deliveryTo: string;
  notes: string;
  status: RequisitionStatus;
  /** Carried through an edit so amending a draft cannot orphan the order it already became. */
  orderId?: string;
  orderNumber?: string;
  lines: LineDraft[];
}

function blankLine(): LineDraft {
  return { id: uid('reql'), stockItemId: '', description: '', quantity: '1', unit: 'Nos', estRate: '', note: '' };
}

function lineFrom(source: RequisitionLine): LineDraft {
  return {
    id: uid('reql'),
    stockItemId: source.stockItemId ?? '',
    description: source.description ?? '',
    quantity: String(source.quantity ?? ''),
    unit: source.unit ?? '',
    estRate: source.estRate === undefined || source.estRate === null ? '' : String(source.estRate),
    note: source.note ?? '',
  };
}

function draftOf(row: PurchaseRequisition): IndentDraft {
  return {
    id: row.id,
    number: row.number,
    date: row.date,
    raisedBy: row.raisedBy,
    department: row.department ?? '',
    requiredBy: row.requiredBy ?? '',
    reason: row.reason ?? '',
    supplierSuggestion: row.supplierSuggestion ?? '',
    deliveryTo: row.deliveryTo ?? '',
    notes: row.notes ?? '',
    status: row.status,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    lines: row.lines.map(lineFrom),
  };
}

function quote(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function RequisitionsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator, operators } = useOperator();
  const dataset = datasetFor(state, client.id);

  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<IndentDraft | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [ask, setAsk] = useState<{ row: PurchaseRequisition; to: RequisitionStatus } | null>(null);
  const [comment, setComment] = useState('');
  const [viewId, setViewId] = useState<string | null>(null);

  const actor = () => operator?.name || client.ownerName || 'Store-keeper';

  const rows = useMemo(
    () =>
      dataset.requisitions
        .filter((row) => (filter === 'all' ? true : row.status === filter))
        .filter((row) => {
          const needle = query.trim().toLowerCase();
          if (!needle) return true;
          return [row.number, row.raisedBy, row.department, row.reason, row.supplierSuggestion]
            .filter(Boolean)
            .some((field) => String(field).toLowerCase().includes(needle));
        })
        // Waiting longest, then most urgent: an approved indent is closer to money than a draft,
        // and a two-week-old pending one is the row a purchasing manager is judged on.
        .sort((left, right) => {
          const leftOver = requisitionOverdue(left, today) ? 0 : 1;
          const rightOver = requisitionOverdue(right, today) ? 0 : 1;
          if (leftOver !== rightOver) return leftOver - rightOver;
          const rank = (row: PurchaseRequisition) =>
            row.status === 'pending' ? 0 : row.status === 'approved' ? 1 : row.status === 'draft' ? 2 : 3;
          if (rank(left) !== rank(right)) return rank(left) - rank(right);
          return left.date.localeCompare(right.date);
        }),
    [dataset.requisitions, filter, query, today],
  );

  const funnel = useMemo(() => requisitionFunnel(dataset.requisitions, today), [dataset.requisitions, today]);

  const counts = useMemo(() => {
    const base = { all: dataset.requisitions.length } as Record<Filter, number>;
    REQUISITION_STATUSES.forEach((row) => {
      base[row.id] = dataset.requisitions.filter((item) => item.status === row.id).length;
    });
    return base;
  }, [dataset.requisitions]);

  const viewed = viewId ? dataset.requisitions.find((row) => row.id === viewId) ?? null : null;

  /** Every name the company might put on an indent, so the raiser is chosen rather than typed. */
  const raiserNames = useMemo(() => {
    const names = new Set<string>([actor()]);
    operators.forEach((row) => {
      if (row.name.trim()) names.add(row.name.trim());
    });
    dataset.requisitions.forEach((row) => {
      if (row.raisedBy.trim()) names.add(row.raisedBy.trim());
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [actor, dataset.requisitions, operators]);

  const openNew = () => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} may not create documents, so no indent can be raised.`, 'error');
      return;
    }
    setErrors([]);
    setDraft({
      id: uid('req'),
      number: '',
      date: today,
      raisedBy: actor(),
      department: '',
      requiredBy: '',
      reason: '',
      supplierSuggestion: '',
      deliveryTo: '',
      notes: '',
      status: 'draft',
      lines: [blankLine()],
    });
  };

  const openEdit = (row: PurchaseRequisition) => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} may not alter documents.`, 'error');
      return;
    }
    if (row.status !== 'draft') {
      toast(
        `An indent marked ${requisitionStatusLabel(row.status)} is already on the record. Cancel it and raise a new one — amending it after the question was asked would rewrite the answer.`,
        'error',
      );
      return;
    }
    setErrors([]);
    setDraft(draftOf(row));
  };

  const patchLine = (id: string, patch: Partial<LineDraft>) => {
    setDraft((previous) =>
      previous
        ? { ...previous, lines: previous.lines.map((line) => (line.id === id ? { ...line, ...patch } : line)) }
        : previous,
    );
  };

  /** Picking an item writes its name and unit into the line — the description is what an approver reads. */
  const pickItem = (id: string, stockItemId: string) => {
    const item = dataset.stockItems.find((entry) => entry.id === stockItemId);
    patchLine(id, {
      stockItemId,
      description: item?.name ?? '',
      unit: item?.unit ?? 'Nos',
      // The item's own rate is a starting point for the estimate, nothing more: an indent quotes
      // what the store thinks it will cost, and the buyer is free to change it on the order.
      estRate: item ? String(item.openingRate ?? '') : '',
    });
  };

  const toLines = (source: IndentDraft): RequisitionLine[] =>
    source.lines
      .filter((line) => line.description.trim())
      .map((line) => ({
        description: line.description.trim(),
        ...(line.stockItemId ? { stockItemId: line.stockItemId } : {}),
        quantity: Math.max(0, toNumber(line.quantity)),
        ...(line.unit.trim() ? { unit: line.unit.trim() } : {}),
        ...(line.estRate.trim() ? { estRate: Math.max(0, toNumber(line.estRate)) } : {}),
        ...(line.note.trim() ? { note: line.note.trim() } : {}),
      }));

  const submit = async (status: 'draft' | 'pending') => {
    if (!draft) return;
    const lines = toLines(draft);
    const candidate: PurchaseRequisition = {
      id: draft.id,
      clientId: client.id,
      number: draft.number,
      date: draft.date,
      raisedBy: draft.raisedBy.trim(),
      ...(draft.department.trim() ? { department: draft.department.trim() } : {}),
      ...(draft.requiredBy ? { requiredBy: draft.requiredBy } : {}),
      ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}),
      ...(draft.supplierSuggestion.trim() ? { supplierSuggestion: draft.supplierSuggestion.trim() } : {}),
      ...(draft.deliveryTo.trim() ? { deliveryTo: draft.deliveryTo.trim() } : {}),
      ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
      lines,
      estimatedValue: requisitionValue(lines),
      status: 'draft',
      ...(draft.orderId ? { orderId: draft.orderId, orderNumber: draft.orderNumber } : {}),
      createdAt: nowISO(),
    };
    const problems = requisitionErrors(candidate, {
      requireReason: status === 'pending',
      knownItems: dataset.stockItems,
    });
    if (problems.length) {
      setErrors(problems);
      toast(problems[0], 'error');
      return;
    }
    // A new indent is saved as a draft even when it is being submitted, so the second action
    // records the hand-over and stamps who asked and when. Skipping straight to pending would
    // put the request in the queue with no request date on it.
    dispatch({ type: 'requisition/save', clientId: client.id, requisition: candidate, actor: actor() });
    if (status === 'pending') {
      dispatch({ type: 'requisition/status', clientId: client.id, requisitionId: draft.id, status: 'pending', actor: actor() });
    }
    await flushCloudWithin();
    if (status === 'pending') {
      toast(
        `${candidate.number || 'Indent'} submitted for approval. ${
          candidate.raisedBy
        } cannot approve it — whoever holds requisition.approve has to.`,
        'success',
      );
    } else {
      toast(`${candidate.number || 'Indent'} saved as a draft. Nothing has been asked yet.`, 'default');
    }
    setDraft(null);
    setErrors([]);
  };

  const move = async (row: PurchaseRequisition, to: RequisitionStatus) => {
    if (!canMoveRequisition(row.status, to)) {
      toast(`An indent marked ${requisitionStatusLabel(row.status)} cannot become ${requisitionStatusLabel(to)}.`, 'error');
      return;
    }
    if (to === 'approved' || to === 'rejected') {
      if (!can('requisition.approve')) {
        toast(`${operator?.name ?? 'This role'} cannot approve indents, so the decision has to wait for someone who can.`, 'error');
        return;
      }
      const problem = requisitionDecisionProblem(row, to, actor());
      if (problem) {
        toast(problem, 'error');
        return;
      }
      setComment('');
      setAsk({ row, to });
      return;
    }
    if (to === 'pending') {
      const problems = requisitionErrors(row, { requireReason: true, knownItems: dataset.stockItems });
      if (problems.length) {
        setDraft(draftOf(row));
        setErrors(problems);
        toast(`${row.number} needs ${problems.length === 1 ? 'one thing' : `${problems.length} things`} before it can be submitted.`, 'error');
        return;
      }
      dispatch({ type: 'requisition/status', clientId: client.id, requisitionId: row.id, status: 'pending', actor: actor() });
      await flushCloudWithin();
      toast(`${row.number} is with the approver now. The clock they are measured on starts today.`, 'success');
      return;
    }
    if (to === 'cancelled') {
      setComment('');
      setAsk({ row, to });
      return;
    }
    if (to === 'ordered') {
      convert(row);
    }
  };

  const decide = async () => {
    if (!ask) return;
    dispatch({
      type: 'requisition/status',
      clientId: client.id,
      requisitionId: ask.row.id,
      status: ask.to,
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      actor: actor(),
    });
    await flushCloudWithin();
    toast(
      ask.to === 'approved'
        ? `${ask.row.number} approved at ${formatINR(ask.row.estimatedValue)}. It can become a purchase order now.`
        : ask.to === 'rejected'
          ? `${ask.row.number} refused${comment.trim() ? ` with the reason kept on the row` : ''}. ${ask.row.raisedBy} can see it.`
          : `${ask.row.number} cancelled. The request and the withdrawal both stay on file.`,
      'success',
    );
    setAsk(null);
    setComment('');
  };

  /**
   * The approved indent becomes a purchase order through lib/requisitions, which is the same
   * function the tests drive. The estimate rides across as the order rate, and the buyer is free
   * to change it — an indent is a request, not a quote.
   */
  const convert = async (row: PurchaseRequisition) => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} may not raise a purchase order.`, 'error');
      return;
    }
    const order = requisitionToOrder(
      row,
      dataset.stockItems,
      today,
      nextOrderNumber(dataset.orders, 'purchase_order', today),
    );
    dispatch({ type: 'requisition/convert', clientId: client.id, requisitionId: row.id, order, actor: actor() });
    await flushCloudWithin();
    setViewId(null);
    toast(`${row.number} became ${order.number} against ${order.partyName}. The books still see nothing until the bill is entered.`, 'success');
  };

  const remove = (row: PurchaseRequisition) => {
    if (row.status !== 'draft') {
      toast(`${row.number} has been ${requisitionStatusLabel(row.status).toLowerCase()}, so it cannot be thrown away — cancel it and the reason stays on file.`, 'error');
      return;
    }
    if (!window.confirm(`Delete draft indent ${row.number}? Its number stays retired and is not reused.`)) return;
    dispatch({ type: 'requisition/delete', clientId: client.id, requisitionId: row.id, actor: actor() });
    toast(`${row.number} deleted. Its number is retired, not reused.`, 'default');
  };

  const exportCsv = () => {
    const lines = [
      'Number,Raised on,Raised by,Department,Needed by,Reason,Suggested supplier,Delivery to,Qty,Estimate,Status,Age (days),Order',
    ];
    dataset.requisitions
      .slice()
      .sort((left, right) => right.date.localeCompare(left.date))
      .forEach((row) => {
        lines.push(
          [
            row.number,
            row.date,
            quote(row.raisedBy),
            quote(row.department ?? ''),
            row.requiredBy ?? '',
            quote(row.reason ?? ''),
            quote(row.supplierSuggestion ?? ''),
            quote(row.deliveryTo ?? ''),
            requisitionQty(row.lines),
            row.estimatedValue.toFixed(2),
            requisitionStatusLabel(row.status),
            requisitionAge(row, today),
            row.orderNumber ?? '',
          ].join(','),
        );
      });
    downloadText(`purchase-requisitions-${today}.csv`, `${lines.join('\n')}\n`, 'text/csv');
    toast(`${dataset.requisitions.length} indents exported.`, 'success');
  };

  const draftValue = draft ? requisitionValue(toLines(draft)) : 0;
  const draftQty = draft ? requisitionQty(toLines(draft)) : 0;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §17 Purchasing · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Purchase indents</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search number, raiser, reason…"
            className="h-10 w-56 text-sm"
            aria-label="Search indents"
          />
          <Button variant="ghost" onClick={exportCsv}>
            <Download className="mr-1 size-4" aria-hidden />
            CSV
          </Button>
          <Button onClick={openNew}>
            <Plus className="mr-1 size-4" aria-hidden />
            New indent
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Waiting on approval"
          value={String(funnel.pending)}
          note={`${formatINR(funnel.pendingValue)} of spend held up`}
        />
        <KpiCard
          label="Approved, not ordered"
          value={String(funnel.approved)}
          note={`${formatINR(funnel.approvedValue)} sanctioned to buy`}
        />
        <KpiCard
          label="Past the needed-by date"
          value={String(funnel.overdue)}
          note={funnel.stale ? `${funnel.stale} pending over a week` : 'nothing overdue or stale'}
        />
        <KpiCard
          label="Longest wait"
          value={`${funnel.oldestDays} d`}
          note="from the day it was raised"
        />
      </div>

      <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
        An indent asks for permission; it does not spend money. Nothing on this screen touches a
        ledger, stock or a GST return — an approved indent only ever becomes a purchase order, and
        that order is what the books see. {can('requisition.approve') ? '' : 'You can raise and submit an indent, but the decision needs an operator holding requisition.approve. '}
        {operator && funnel.pending ? `Signed in as ${operator.name}: ${funnel.pending} indent${funnel.pending === 1 ? '' : 's'} is waiting, and your own requests cannot be approved by you (§17.3).` : ''}
      </p>

      <SegmentedControl
        ariaLabel="Filter indents by status"
        value={filter}
        onChange={(id) => setFilter(id as Filter)}
        items={[
          { id: 'all', label: 'All', count: counts.all },
          ...REQUISITION_STATUSES.map((row) => ({ id: row.id, label: row.label, count: counts[row.id] })),
        ]}
      />

      {!dataset.requisitions.length ? (
        <div className="flex flex-col items-center gap-3 rounded-sm border border-dashed border-border bg-card p-10 text-center">
          <ClipboardCheck className="size-6 text-muted-foreground" aria-hidden />
          <p className="font-serif text-lg">No indents yet.</p>
          <p className="max-w-md text-sm text-muted-foreground">
            Raise one when someone in the store needs something bought: what it is, how many, what
            it will roughly cost, when it is needed and why. The approver reads that line before
            saying yes.
          </p>
          <Button onClick={openNew}>
            <Plus className="mr-1 size-4" aria-hidden />
            New indent
          </Button>
        </div>
      ) : !rows.length ? (
        <p className="rounded-sm border border-border bg-card p-6 text-sm text-muted-foreground">
          Nothing matches {filter === 'all' ? 'that search' : `${requisitionStatusLabel(filter as RequisitionStatus).toLowerCase()} indents`}.
        </p>
      ) : (
        <Table minWidth={1040}>
          <THead>
            <Tr>
              <Th>Number</Th>
              <Th>Raised</Th>
              <Th>Asking for</Th>
              <Th>Needed by</Th>
              <Th align="right">Qty</Th>
              <Th align="right">Estimate</Th>
              <Th>Status</Th>
              <Th align="right">Age</Th>
              <Th align="right"> </Th>
            </Tr>
          </THead>
          {rows.map((row) => {
            const overdue = requisitionOverdue(row, today);
            const age = requisitionAge(row, today);
            const self = row.raisedBy.trim().toLowerCase() === actor().trim().toLowerCase();
            const meta = REQUISITION_STATUSES.find((entry) => entry.id === row.status);
            return (
              <Tr key={row.id}>
                <Td mono className="font-medium">{row.number}</Td>
                <Td>
                  <p className="text-sm">{row.raisedBy}</p>
                  <p className="font-mono text-[10px] text-muted-foreground">
                    {formatDate(row.date)}
                    {row.department ? ` · ${row.department}` : ''}
                  </p>
                </Td>
                <Td>
                  <p className="text-sm">
                    {row.lines.length} line{row.lines.length === 1 ? '' : 's'} ·{' '}
                    {row.lines[0]?.description ?? '—'}
                    {row.lines.length > 1 ? ` +${row.lines.length - 1}` : ''}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {row.reason?.trim() || 'no reason recorded'}
                    {row.supplierSuggestion ? ` · for ${row.supplierSuggestion}` : ''}
                  </p>
                </Td>
                <Td mono className={cn(overdue && 'text-red-700')}>
                  {row.requiredBy ? formatDate(row.requiredBy) : '—'}
                  {overdue ? (
                    <span className="ml-1 inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.12em]">
                      <TriangleAlert className="size-3.5" aria-hidden />
                      late
                    </span>
                  ) : null}
                </Td>
                <Td align="right" mono>{requisitionQty(row.lines)}</Td>
                <Td align="right" mono>{row.estimatedValue ? formatINR(row.estimatedValue) : '—'}</Td>
                <Td>
                  <span
                    className={cn(
                      'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                      TONE_CLASS[meta?.tone ?? 'muted'],
                    )}
                    title={meta?.means}
                  >
                    {requisitionStatusLabel(row.status)}
                  </span>
                  {row.orderNumber ? (
                    <p className="mt-1 font-mono text-[10px] text-muted-foreground">{row.orderNumber}</p>
                  ) : null}
                </Td>
                <Td align="right" mono className={cn(age > 7 && row.status === 'pending' && 'text-amber-700')}>
                  {age} d
                </Td>
                <Td align="right">
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <Button variant="link" size="sm" onClick={() => setViewId(row.id)}>
                      <Eye className="mr-1 size-3.5" aria-hidden />
                      Read
                    </Button>
                    {row.status === 'draft' ? (
                      <>
                        <Button variant="link" size="sm" onClick={() => openEdit(row)}>
                          <Pencil className="mr-1 size-3.5" aria-hidden />
                          Amend
                        </Button>
                        <Button variant="link" size="sm" onClick={() => move(row, 'pending')}>
                          <Send className="mr-1 size-3.5" aria-hidden />
                          Submit
                        </Button>
                        <Button variant="link" size="sm" onClick={() => remove(row)}>
                          <Trash2 className="mr-1 size-3.5" aria-hidden />
                          Delete
                        </Button>
                      </>
                    ) : null}
                    {row.status === 'pending' ? (
                      <>
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => move(row, 'approved')}
                          title={
                            self
                              ? `${row.raisedBy} raised this indent, so §17.3 refuses your approval`
                              : 'Sanction the spend and let it become an order'
                          }
                        >
                          <Check className="mr-1 size-3.5" aria-hidden />
                          Approve
                        </Button>
                        <Button variant="link" size="sm" onClick={() => move(row, 'rejected')}>
                          <X className="mr-1 size-3.5" aria-hidden />
                          Refuse
                        </Button>
                      </>
                    ) : null}
                    {row.status === 'approved' ? (
                      <>
                        <Button variant="link" size="sm" onClick={() => convert(row)}>
                          <ArrowRightLeft className="mr-1 size-3.5" aria-hidden />
                          To order
                        </Button>
                        <Button variant="link" size="sm" onClick={() => move(row, 'cancelled')}>
                          <Ban className="mr-1 size-3.5" aria-hidden />
                          Cancel
                        </Button>
                      </>
                    ) : null}
                  </div>
                </Td>
              </Tr>
            );
          })}
        </Table>
      )}

      {/* ------------------------------------------------------------- the indent form */}
      <Dialog
        open={draft !== null}
        onClose={() => {
          setDraft(null);
          setErrors([]);
        }}
        title={draft?.number ? `Indent ${draft.number}` : 'New purchase indent'}
        description="What the store needs, what it will roughly cost and why it is needed now. The estimate guides the approver; it is never a booked rate and nothing here posts to the books."
        footer={
          draft ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setDraft(null);
                  setErrors([]);
                }}
              >
                Close
              </Button>
              <Button variant="secondary" onClick={() => submit('draft')}>
                Save draft
              </Button>
              <Button onClick={() => submit('pending')}>
                <Send className="mr-1 size-4" aria-hidden />
                Submit for approval
              </Button>
            </>
          ) : null
        }
      >
        {draft ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Raised on" htmlFor="req-date" className="w-full">
                <Input
                  id="req-date"
                  type="date"
                  value={draft.date}
                  onChange={(event) => setDraft({ ...draft, date: event.target.value })}
                  className="font-mono text-xs"
                />
              </Field>
              <Field
                label="Raised by"
                htmlFor="req-raiser"
                hint="this person cannot approve their own indent (§17.3)"
                className="w-full"
              >
                <Select
                  id="req-raiser"
                  value={draft.raisedBy}
                  onChange={(event) => setDraft({ ...draft, raisedBy: event.target.value })}
                >
                  {!raiserNames.includes(draft.raisedBy) && draft.raisedBy ? (
                    <option value={draft.raisedBy}>{draft.raisedBy}</option>
                  ) : null}
                  {raiserNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Department / cost centre (optional)" htmlFor="req-dept" className="w-full">
                <Input
                  id="req-dept"
                  value={draft.department}
                  onChange={(event) => setDraft({ ...draft, department: event.target.value })}
                  placeholder="Maintenance"
                />
              </Field>
              <Field
                label="Needed by (optional)"
                htmlFor="req-by"
                hint="what makes an old pending indent urgent"
                className="w-full"
              >
                <Input
                  id="req-by"
                  type="date"
                  value={draft.requiredBy}
                  onChange={(event) => setDraft({ ...draft, requiredBy: event.target.value })}
                  className="font-mono text-xs"
                />
              </Field>
            </div>

            <Field
              label="Why it is needed"
              htmlFor="req-reason"
              hint="the sentence an approver acts on — a job, a machine, a customer order"
              className="w-full"
            >
              <Input
                id="req-reason"
                value={draft.reason}
                onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
                placeholder="Line 2 is out of M6 x 40 bolts and the Thursday run stops without them"
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Suggested supplier (optional)" htmlFor="req-supplier" className="w-full">
                <Input
                  id="req-supplier"
                  value={draft.supplierSuggestion}
                  onChange={(event) => setDraft({ ...draft, supplierSuggestion: event.target.value })}
                  placeholder="Leave blank and the order opens to be nominated"
                />
              </Field>
              <Field label="Deliver to (optional)" htmlFor="req-deliver" className="w-full">
                <Input
                  id="req-deliver"
                  value={draft.deliveryTo}
                  onChange={(event) => setDraft({ ...draft, deliveryTo: event.target.value })}
                  placeholder="Main godown"
                />
              </Field>
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  What is being asked for
                </p>
                <p className="font-mono text-xs tabular-nums text-muted-foreground">
                  {draftQty} units · {formatINR(draftValue)}
                </p>
              </div>
              <div className="space-y-2">
                {draft.lines.map((line, index) => (
                  <div key={line.id} className="grid gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <Select
                        aria-label={`Stock item on line ${index + 1}`}
                        value={line.stockItemId}
                        onChange={(event) => pickItem(line.id, event.target.value)}
                      >
                        <option value="">Not on the item master…</option>
                        {dataset.stockItems.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                            {item.unit ? ` (${item.unit})` : ''}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        aria-label={`Description on line ${index + 1}`}
                        value={line.description}
                        onChange={(event) => patchLine(line.id, { description: event.target.value })}
                        placeholder="M6 x 40 hex bolt"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <Input
                        aria-label={`Quantity on line ${index + 1}`}
                        value={line.quantity}
                        onChange={(event) => patchLine(line.id, { quantity: event.target.value })}
                        inputMode="decimal"
                        className="text-right font-mono text-xs"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <Input
                        aria-label={`Unit on line ${index + 1}`}
                        value={line.unit}
                        onChange={(event) => patchLine(line.id, { unit: event.target.value })}
                        className="text-center font-mono text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2 flex gap-1">
                      <Input
                        aria-label={`Estimated rate on line ${index + 1}`}
                        value={line.estRate}
                        onChange={(event) => patchLine(line.id, { estRate: event.target.value })}
                        inputMode="decimal"
                        placeholder="₹ each"
                        className="text-right font-mono text-xs"
                      />
                      {draft.lines.length > 1 ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove line ${index + 1}`}
                          onClick={() =>
                            setDraft({ ...draft, lines: draft.lines.filter((entry) => entry.id !== line.id) })
                          }
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="mt-2"
                onClick={() => setDraft({ ...draft, lines: [...draft.lines, blankLine()] })}
              >
                <Plus className="mr-1 size-3.5" aria-hidden />
                Add a line
              </Button>
            </div>

            <Field label="Note for the buyer (optional)" htmlFor="req-notes" className="w-full">
              <Input
                id="req-notes"
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                placeholder="Ask for the 1000-piece rate before ordering"
              />
            </Field>

            {errors.length ? (
              <div className="space-y-1 rounded-sm border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                <p className="flex items-center gap-2 font-medium">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden />
                  Fix before this can go anywhere
                </p>
                <ul className="ml-6 list-disc space-y-1">
                  {errors.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {/* ------------------------------------------------- the decision, with its comment */}
      <Dialog
        open={ask !== null}
        onClose={() => setAsk(null)}
        title={
          ask
            ? `${requisitionStatusLabel(ask.to)} ${ask.row.number}`
            : 'Decision'
        }
        description={
          ask?.to === 'approved'
            ? 'Approving sanctions the spend. It does not buy anything: the next step is turning the indent into a purchase order, and the buyer may still change the rate.'
            : ask?.to === 'rejected'
              ? 'The reason you give is stored on the indent and read by whoever asked. A refused indent is not deleted — the answer stays on the record.'
              : 'Cancelling withdraws the request before anything is bought. The indent, the request and the withdrawal all stay on file.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsk(null)}>
              Go back
            </Button>
            <Button variant={ask?.to === 'approved' ? 'primary' : 'destructive'} onClick={decide}>
              {ask?.to === 'approved' ? 'Release the indent' : ask?.to === 'rejected' ? 'Refuse it' : 'Cancel the indent'}
            </Button>
          </>
        }
      >
        {ask ? (
          <div className="space-y-3">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Raiser</dt>
                <dd>{ask.row.raisedBy}</dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Estimated</dt>
                <dd className="font-mono tabular-nums">{formatINR(ask.row.estimatedValue)}</dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Raised</dt>
                <dd>
                  {formatDate(ask.row.date)} · {requisitionAge(ask.row, today)} days ago
                </dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Needed by</dt>
                <dd>{ask.row.requiredBy ? formatDate(ask.row.requiredBy) : 'not set'}</dd>
              </div>
            </dl>
            <p className="rounded-sm border border-border bg-muted/40 p-2 text-sm">
              {ask.row.reason?.trim() || 'No reason was recorded — approve only after the raiser states what it is for.'}
            </p>
            <Field
              label={ask.to === 'cancelled' ? 'Why it is being withdrawn' : 'Decision note'}
              htmlFor="req-comment"
              hint={ask.to === 'rejected' ? 'the raiser sees this; a bare no teaches the store nothing' : 'optional, stored with the decision'}
              className="w-full"
            >
              <Input
                id="req-comment"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                placeholder={
                  ask.to === 'rejected'
                    ? 'Wrong size — check the drawing first'
                    : ask.to === 'approved'
                      ? 'Needed for the Thursday run'
                      : 'Bought locally instead'
                }
              />
            </Field>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {ask.row.lines.map((line, index) => (
                <li key={`${line.description}-${index}`} className="flex justify-between gap-3">
                  <span>{line.description}</span>
                  <span className="font-mono text-xs tabular-nums">
                    {line.quantity} {line.unit ?? ''}
                    {line.estRate ? ` · ${formatINR(round2(line.quantity * line.estRate))}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Dialog>

      {/* ---------------------------------------------------------------- the full record */}
      <Dialog
        open={viewed !== null}
        onClose={() => setViewId(null)}
        title={viewed ? `${viewed.number} · ${requisitionStatusLabel(viewed.status)}` : 'Indent'}
        description="The whole history of one request: what was asked, what it was for, who decided and what it became."
        footer={
          viewed ? (
            <>
              <Button variant="ghost" onClick={() => setViewId(null)}>
                Close
              </Button>
              {canMoveRequisition(viewed.status, 'ordered') ? (
                <Button onClick={() => convert(viewed)}>
                  <ArrowRightLeft className="mr-1 size-4" aria-hidden />
                  Make purchase order
                </Button>
              ) : null}
              {requisitionMoves(viewed.status).filter((move2) => move2 !== 'ordered').map((next) => (
                <Button key={next} variant={next === 'rejected' || next === 'cancelled' ? 'secondary' : 'primary'} onClick={() => move(viewed, next)}>
                  {next === 'pending' ? 'Submit' : next === 'approved' ? 'Approve' : next === 'rejected' ? 'Refuse' : 'Cancel'}
                </Button>
              ))}
            </>
          ) : null
        }
      >
        {viewed ? (
          <div className="space-y-3 text-sm">
            <dl className="grid gap-2 sm:grid-cols-2">
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Raised</dt>
                <dd>
                  {viewed.raisedBy}
                  {viewed.department ? ` · ${viewed.department}` : ''} on {formatDate(viewed.date)}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Needed by</dt>
                <dd>{viewed.requiredBy ? formatDate(viewed.requiredBy) : 'not set'}</dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Suggested supplier</dt>
                <dd>{viewed.supplierSuggestion?.trim() || 'to be nominated'}</dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Deliver to</dt>
                <dd>{viewed.deliveryTo?.trim() || '—'}</dd>
              </div>
            </dl>
            <p className="rounded-sm border border-border bg-muted/40 p-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Why · </span>
              {viewed.reason?.trim() || 'no reason recorded'}
            </p>
            <Table minWidth={420}>
              <THead>
                <Tr>
                  <Th>Item</Th>
                  <Th align="right">Qty</Th>
                  <Th align="right">Est. rate</Th>
                  <Th align="right">Line</Th>
                </Tr>
              </THead>
              {viewed.lines.map((line, index) => (
                <Tr key={`${line.description}-${index}`}>
                  <Td>
                    {line.description}
                    {line.note ? <p className="text-[11px] text-muted-foreground">{line.note}</p> : null}
                  </Td>
                  <Td align="right" mono>
                    {line.quantity} {line.unit ?? ''}
                  </Td>
                  <Td align="right" mono>{line.estRate ? formatINR(line.estRate) : '—'}</Td>
                  <Td align="right" mono>
                    {line.estRate ? formatINR(round2(line.quantity * line.estRate)) : '—'}
                  </Td>
                </Tr>
              ))}
            </Table>
            <p className="font-mono text-xs tabular-nums text-muted-foreground">
              Estimated total {formatINR(viewed.estimatedValue)} · raised {requisitionAge(viewed, today)} days ago
            </p>
            {viewed.approval ? (
              <p className="rounded-sm border border-border p-2 text-xs text-muted-foreground">
                Requested by {viewed.approval.requestedBy || '—'}
                {viewed.approval.requestedAt ? ` on ${formatDateTime(viewed.approval.requestedAt)}` : ''}
                {viewed.approval.decidedAt
                  ? ` · ${viewed.approval.decision ?? 'decided'} by ${viewed.approval.decidedBy || '—'} on ${formatDateTime(viewed.approval.decidedAt)}`
                  : ' · awaiting a decision'}
                {viewed.approval.comment ? ` · "${viewed.approval.comment}"` : ''}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No approval has been sought yet, so nothing on this indent has been sanctioned.
              </p>
            )}
            {viewed.orderNumber ? (
              <p className="rounded-sm border border-emerald-300 bg-emerald-50 p-2 text-sm text-emerald-900">
                Became purchase order {viewed.orderNumber}. The order is where the goods, the rate and
                the bill live — amend it on the Orders screen.
              </p>
            ) : null}
            {viewed.notes ? <p className="text-xs text-muted-foreground">{viewed.notes}</p> : null}
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}
