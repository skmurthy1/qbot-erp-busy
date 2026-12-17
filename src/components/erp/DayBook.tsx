import {
  CalendarClock,
  Check,
  Filter,
  History,
  Lock,
  Mail,
  MessageCircle,
  Paperclip,
  Pencil,
  Plus,
  Printer,
  Repeat,
  ShieldCheck,
  Trash2,
  Undo2,
  UserCog,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Button, buttonClasses } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Permission, Voucher, VoucherType } from '@/types/erp';
import { addDays, formatDate, formatShortDate } from '@/lib/date';
import { flushCloudWithin } from '@/lib/cloudFlush';
import { countOf } from '@/lib/count';
import {
  ERP_FILTER_EVENT,
  ERP_VIEW_EVENT,
  PENDING_VOUCHER_ALTER_KEY,
  VOUCHER_ALTER_EVENT,
  VOUCHER_META,
  VOUCHER_ORDER,
} from '@/lib/constants';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { uid } from '@/lib/id';
import { documentMessage, mailtoLink } from '@/lib/delivery';
import { deliverInvoiceOnWhatsApp } from '@/lib/invoicePdf';
import { isStaleBuildError } from '@/lib/staleBuild';
import { partyPhone } from '@/lib/whatsapp';
import { printVoucherFor } from '@/lib/print';
import { voucherToLedgerEntries } from '@/lib/gst';
import {
  LIFECYCLE_RULES,
  STATE_LABEL,
  STATE_TONE,
  alterationCount,
  allowedOperations,
  approvalQueue,
  canDelete,
  copyOfVoucher,
  deleteReasonProblem,
  deriveState,
  filedPeriodGate,
  isPostDatedVoucher,
  lifecycleRule,
  nextFreeNumber,
  periodLockGate,
  reversalSchedule,
  type LifecycleState,
} from '@/lib/voucherLifecycle';
import { OPERATION_RIGHTS, gateOperations } from '@/lib/security';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

type TypeFilter = 'all' | VoucherType;
type StateFilter = 'all' | LifecycleState;

export function DayBook({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  // P-210 — the lifecycle says what a state allows; the operator says what this person may do.
  const { operator: workingAs, can } = useOperator();

  const [type, setType] = useState<TypeFilter>('all');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailed, setDetailed] = useState(true);
  const [removing, setRemoving] = useState<{ voucher: Voucher; mode: 'delete' | 'void' } | null>(null);
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState<Voucher | null>(null);
  const [comment, setComment] = useState('');
  const [sharingPdf, setSharingPdf] = useState(false);
  const typeRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    const focusFilter = () => typeRef.current?.focus();
    const toggleView = () => setDetailed((value) => !value);
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    window.addEventListener(ERP_VIEW_EVENT, toggleView);
    return () => {
      window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
      window.removeEventListener(ERP_VIEW_EVENT, toggleView);
    };
  }, []);

  const counts = useMemo(() => {
    const base = { all: 0 } as Record<TypeFilter, number>;
    for (const voucherType of VOUCHER_ORDER) base[voucherType] = 0;
    for (const voucher of dataset.vouchers) {
      if ((from && voucher.date < from) || (to && voucher.date > to)) continue;
      base.all += 1;
      base[voucher.type] += 1;
    }
    return base;
  }, [dataset.vouchers, from, to]);

  const stateOf = useMemo(() => {
    const map = new Map<string, LifecycleState>();
    for (const voucher of dataset.vouchers) map.set(voucher.id, deriveState(dataset, voucher, today));
    return map;
  }, [dataset, today]);

  const stateCounts = useMemo(() => {
    const base = { all: 0 } as Record<StateFilter, number>;
    for (const rule of LIFECYCLE_RULES) base[rule.state] = 0;
    for (const voucher of dataset.vouchers) {
      if ((from && voucher.date < from) || (to && voucher.date > to)) continue;
      if (type !== 'all' && voucher.type !== type) continue;
      base.all += 1;
      base[stateOf.get(voucher.id) ?? 'draft'] += 1;
    }
    return base;
  }, [dataset.vouchers, stateOf, from, to, type]);

  const queue = useMemo(() => approvalQueue(dataset), [dataset]);

  // P-062 — entries booked with a date to unwind themselves. The mirror journal is
  // not raised until an operator (or the closing routine) asks for it, so the day
  // book carries the waiting list rather than hiding it in the voucher.
  const reversals = useMemo(() => reversalSchedule(dataset, today), [dataset, today]);
  // P-063 — posted today, effective later. Badged so the period is not closed early.
  const postDated = useMemo(
    () =>
      dataset.vouchers.filter(
        (voucher) => !voucher.deleted && isPostDatedVoucher(voucher, today),
      ),
    [dataset.vouchers, today],
  );

  const rows = useMemo(
    () =>
      dataset.vouchers
        .filter((voucher) => type === 'all' || voucher.type === type)
        .filter((voucher) => stateFilter === 'all' || stateOf.get(voucher.id) === stateFilter)
        .filter((voucher) => (!from || voucher.date >= from) && (!to || voucher.date <= to))
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
    [dataset.vouchers, type, stateFilter, stateOf, from, to],
  );

  const total = rows.reduce((sum, voucher) => sum + voucher.total, 0);
  const documents = rows.filter((voucher) => VOUCHER_META[voucher.type].posting === false).length;
  const selected = selectedId
    ? dataset.vouchers.find((voucher) => voucher.id === selectedId) ?? null
    : null;
  const postings = selected
    ? dataset.ledgers.filter((entry) => entry.voucherId === selected.id)
    : [];

  const sharePhone = selected ? partyPhone(dataset.accounts, selected.partyName) : null;
  const shareText = selected
    ? documentMessage({
        from: client.businessName,
        label: VOUCHER_META[selected.type].label,
        number: selected.number,
        date: selected.date,
        amount: formatINRDecimal(selected.total),
        party: selected.partyName,
      })
    : '';

  const sendWhatsApp = () => {
    if (!selected || sharingPdf) return;
    const voucher = selected;
    setSharingPdf(true);
    deliverInvoiceOnWhatsApp(dataset, client, voucher, shareText, sharePhone)
      .then((outcome) => {
        if (outcome === 'shared') {
          toast('Invoice PDF handed to WhatsApp', 'success');
        } else if (outcome === 'downloaded') {
          toast(
            'PDF downloaded and WhatsApp opened — attach the downloaded PDF to the message.',
            'default',
          );
        } else if (outcome === 'blocked') {
          toast('PDF downloaded — allow pop-ups to open WhatsApp, or attach it yourself.', 'default');
        }
      })
      .catch((error) =>
        toast(
          isStaleBuildError(error)
            ? 'CloudBills just updated — reload to prepare the PDF.'
            : 'Could not prepare the invoice PDF',
          'error',
        ),
      )
      .finally(() => setSharingPdf(false));
  };

  const canApprove = can('voucher.approve');

  /** The rights this operator is missing — drives the note under the filters (P-210). */
  const hiddenRights = workingAs
    ? Array.from(
        new Set(
          Object.values(OPERATION_RIGHTS).filter(
            (right): right is Permission => right !== null && !can(right),
          ),
        ),
      ).map((right) => right.split('.')[1])
    : [];

  const openAlter = (voucher: Voucher) => {
    if (!can('voucher.alter')) {
      toast(
        `${workingAs?.name ?? 'This operator'} is not allowed to alter vouchers — the owner grants the right under Security control (Alt+O).`,
        'error',
      );
      return;
    }
    const current = stateOf.get(voucher.id) ?? 'draft';
    if (!allowedOperations(current, { canApprove }).edit) {
      const lock = periodLockGate(dataset, voucher.date);
      toast(
        lock.blocked
          ? lock.note
          : `${STATE_LABEL[current]} — this state is not editable. Reverse it, or alter after the lock is lifted (§17.3 line 18${23 + LIFECYCLE_RULES.findIndex((rule) => rule.state === current)})`,
        'error',
      );
      return;
    }
    window.sessionStorage.setItem(PENDING_VOUCHER_ALTER_KEY, voucher.id);
    window.dispatchEvent(new CustomEvent(VOUCHER_ALTER_EVENT, { detail: voucher.id }));
    setSelectedId(null);
    window.location.hash = '#/erp/voucher';
    toast(`${voucher.number} opened for alteration — the reason is captured on save (UI-353)`, 'default');
  };

  const repeatVoucher = (voucher: Voucher) => {
    if (!can('voucher.create')) {
      toast(
        `${workingAs?.name ?? 'This operator'} is not allowed to create vouchers, so a repeat is refused (UI-357).`,
        'error',
      );
      return;
    }
    const copy = copyOfVoucher(voucher, {
      id: uid('vch'),
      number: nextFreeNumber(dataset, voucher.type, today),
      date: today,
      by: workingAs?.name || client.ownerName || 'Workspace user',
    });
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher: copy,
      entries: voucherToLedgerEntries(copy, dataset.accounts),
      actor: workingAs?.name || client.ownerName || 'Workspace user',
    });
    setSelectedId(null);
    toast(`${copy.number} drafted as a copy of ${voucher.number} — new number, no IRN, nothing allocated (UI-357)`, 'success');
  };

  /**
   * P-062 — the reversal of an auto-reversing entry is its own journal, posted on
   * the stored `reversesOn` unless the operator pulls it forward. Reversing is a
   * posting act, so it needs voucher.post; the original is left untouched (§17.3).
   */
  const reverseNow = (voucher: Voucher, on?: ISODate) => {
    if (!can('voucher.post')) {
      toast(
        `${workingAs?.name ?? 'This operator'} is not allowed to post vouchers, so the reversal stays queued (P-062).`,
        'error',
      );
      return;
    }
    dispatch({
      type: 'voucher/reverse',
      clientId: client.id,
      voucherId: voucher.id,
      ...(on ? { on } : {}),
      actor: workingAs?.name || client.ownerName || 'Workspace user',
    });
    setSelectedId(null);
    toast(
      `${voucher.number} reversed on ${on ?? voucher.reversesOn ?? today} — the original entry keeps its own history (P-062)`,
      'success',
    );
  };

  const confirmRemove = async () => {
    if (!removing) return;
    if (!can('voucher.delete')) {
      toast(
        `${workingAs?.name ?? 'This operator'} is not allowed to delete or void a document (UI-352) — record the reason against it instead, or ask the owner for the right.`,
        'error',
      );
      return;
    }
    const problem = deleteReasonProblem(reason);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    const voucher = removing.voucher;
    const gate = canDelete(dataset, voucher, today);
    if (removing.mode === 'delete' && !gate.ok) {
      toast(`${gate.reasons[0]} — void the document instead of deleting it (SPEC-123)`, 'error');
      return;
    }
    dispatch({
      type: 'voucher/delete',
      clientId: client.id,
      voucherId: voucher.id,
      reason: removing.mode === 'void' ? `Void · ${reason.trim()}` : reason.trim(),
    });
    await flushCloudWithin();
    toast(
      removing.mode === 'void'
        ? `${voucher.number} voided — the number stays in the document register with its reason (§17.3 void)`
        : `${voucher.number} deleted with the reason recorded — the books forget it, the audit trail does not (UI-352)`,
      'success',
    );
    setRemoving(null);
    setReason('');
    setSelectedId(null);
  };

  const decide = async (voucher: Voucher, decision: 'approved' | 'rejected') => {
    if (!canApprove) {
      toast(
        `${workingAs?.name ?? 'This operator'} holds no approval right — only a role with voucher.approve may accept or send back (§17.3 approved).`,
        'error',
      );
      return;
    }
    const by = workingAs?.name || client.ownerName || 'Approver';
    if (decision === 'approved') {
      const lock = periodLockGate(dataset, voucher.date);
      if (lock.blocked) {
        toast(lock.note, 'error');
        return;
      }
      const filed = filedPeriodGate(dataset, voucher.date);
      if (filed.blocked) {
        toast(filed.path, 'error');
        return;
      }
      dispatch({ type: 'voucher/approve', clientId: client.id, voucherId: voucher.id, by, actor: by, comment: comment.trim() || undefined });
      await flushCloudWithin();
      toast(`${voucher.number} approved by ${by} — it now counts in the books and in the return (§17.3 approved)`, 'success');
    } else {
      if (!comment.trim()) {
        toast('A rejection needs the reason — the author edits and resubmits against it (§17.3 needs_review)', 'error');
        return;
      }
      dispatch({ type: 'voucher/reject', clientId: client.id, voucherId: voucher.id, by, actor: by, comment: comment.trim() });
      await flushCloudWithin();
      toast(`${voucher.number} sent back to ${voucher.partyName || 'the author'} as a draft with your note (TC-062)`, 'success');
      setRejecting(null);
    }
    setComment('');
    setSelectedId(null);
  };

  const flipPosting = async (voucher: Voucher, next: 'post' | 'unpost') => {
    if (!can('voucher.post')) {
      toast(
        `${workingAs?.name ?? 'This operator'} may not ${next === 'post' ? 'post to the ledger' : 'withdraw a posting'} — the entry stays as it is (P-210).`,
        'error',
      );
      return;
    }
    if (next === 'post') {
      const lock = periodLockGate(dataset, voucher.date);
      if (lock.blocked) {
        toast(lock.note, 'error');
        return;
      }
      const filed = filedPeriodGate(dataset, voucher.date);
      if (filed.blocked) {
        toast(filed.path, 'error');
        return;
      }
      dispatch({ type: 'voucher/post', clientId: client.id, voucherId: voucher.id });
      await flushCloudWithin();
      toast(`${voucher.number} posted — ledgers regenerated (§17.3 saved)`, 'success');
    } else {
      dispatch({ type: 'voucher/unpost', clientId: client.id, voucherId: voucher.id });
      await flushCloudWithin();
      toast(`${voucher.number} unposted — its ledger entries are withdrawn, the document stays visible (UI-300 region A)`, 'success');
    }
    setSelectedId(null);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Voucher type
          </span>
          <Select
            ref={typeRef}
            value={type}
            onChange={(event) => setType(event.target.value as TypeFilter)}
            className="mt-1 h-9 w-48 text-xs"
            aria-label="Filter day book by voucher type"
          >
            <option value="all">All voucher types ({counts.all})</option>
            {VOUCHER_ORDER.map((voucherType) => (
              <option key={voucherType} value={voucherType}>
                {VOUCHER_META[voucherType].label} ({counts[voucherType]})
              </option>
            ))}
          </Select>
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              From
            </span>
            <Input
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              className="mt-1 h-9 w-40 font-mono text-xs"
            />
          </label>
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              To
            </span>
            <Input
              type="date"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              className="mt-1 h-9 w-40 font-mono text-xs"
            />
          </label>
        </div>
        <a
          href="#/erp/voucher"
          className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'mb-0.5' })}
        >
          <Plus className="size-3.5" />
          New voucher
        </a>
        <button
          type="button"
          onClick={() => setDetailed((value) => !value)}
          aria-pressed={!detailed}
          title="Change view (Ctrl+H)"
          className="mb-0.5 inline-flex h-9 items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          View: {detailed ? 'Detailed' : 'Compact'}
          <span className="rounded-sm border border-border px-1 font-mono text-[9px]">Ctrl+H</span>
        </button>
        <p className="ml-auto flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          <Filter className="size-3" />
          {countOf(rows.length, 'voucher')}
          {documents > 0 ? ` · ${countOf(documents, 'document')}` : ''} · {formatINR(total)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          ariaLabel="Filter by lifecycle state"
          value={stateFilter}
          onChange={(value) => setStateFilter(value as StateFilter)}
          items={[
            { id: 'all', label: 'All', count: stateCounts.all },
            ...LIFECYCLE_RULES.map((rule) => ({
              id: rule.state,
              label: STATE_LABEL[rule.state],
              count: stateCounts[rule.state] ?? 0,
            })),
          ]}
        />
        {stateFilter !== 'all' ? (
          <p className="text-[11px] text-muted-foreground">{lifecycleRule(stateFilter).inReturns}</p>
        ) : null}
      </div>

      {workingAs && hiddenRights.length ? (
        <p className="flex flex-wrap items-center gap-1.5 rounded-sm border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
          <UserCog className="size-3.5 shrink-0" />
          <span>
            Working as <span className="font-medium text-foreground">{workingAs.name}</span> ·{' '}
            {hiddenRights.join(' · ')} actions stay greyed out. The owner grants the right under
            Security control (Alt+O).
          </span>
        </p>
      ) : null}

      {queue.length ? (
        <button
          type="button"
          onClick={() => setStateFilter('needs_review')}
          className="flex w-full flex-wrap items-center gap-2 rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2 text-left"
        >
          <ShieldCheck className="size-3.5 text-brand-amber" />
          <span className="text-xs font-medium">
            {queue.length} voucher{queue.length > 1 ? 's' : ''} waiting on an approver
          </span>
          <span className="text-[11px] text-muted-foreground">
            {queue
              .slice(0, 3)
              .map((voucher) => `${voucher.number} · ${formatINR(voucher.total)}`)
              .join(' · ')}
            {queue.length > 3 ? ` · +${queue.length - 3} more` : ''} · none of these may appear in a GSTR-1 export (§17.3)
          </span>
        </button>
      ) : null}

      {reversals.length ? (
        <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Undo2 className="size-3.5 text-brand-amber" />
            <span className="text-xs font-medium">
              {reversals.length} auto-reversing {reversals.length > 1 ? 'entries' : 'entry'} still to unwind
            </span>
            <span className="text-[11px] text-muted-foreground">
              P-062 — each one posts its own mirror journal; the original entry is never edited (§17.3 line 1826)
            </span>
          </div>
          <ul className="mt-2 space-y-1">
            {reversals.slice(0, 4).map((row) => (
              <li key={row.voucher.id} className="flex flex-wrap items-center gap-2 text-xs">
                <a
                  href={`#/erp/voucher?id=${row.voucher.id}`}
                  className="font-mono text-brand-amber underline-offset-2 hover:underline"
                >
                  {row.voucher.number}
                </a>
                <span className="text-muted-foreground">{row.voucher.partyName}</span>
                <span>{formatINR(row.voucher.total)}</span>
                <span className={row.due ? 'text-brand-amber' : 'text-muted-foreground'}>
                  {row.due
                    ? `due ${formatShortDate(row.on)}`
                    : `unwinds in ${row.daysAway} day${row.daysAway === 1 ? '' : 's'}`}
                </span>
                <button
                  type="button"
                  onClick={() => reverseNow(row.voucher)}
                  className={buttonClasses({
                    size: 'sm',
                    variant: 'ghost',
                    className: 'h-6 px-2 text-[11px]',
                  })}
                >
                  Post reversal
                </button>
              </li>
            ))}
            {reversals.length > 4 ? (
              <li className="text-[11px] text-muted-foreground">
                +{reversals.length - 4} more waiting on their reversal date
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}

      {postDated.length ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-border bg-card px-3 py-2">
          <CalendarClock className="size-3.5 text-primary" />
          <span className="text-xs font-medium">
            {postDated.length} post-dated {postDated.length > 1 ? 'entries' : 'entry'} effective after today
          </span>
          <span className="text-[11px] text-muted-foreground">
            P-063 — keyed {postDated
              .slice(0, 3)
              .map((voucher) => `${voucher.number} → ${formatShortDate(voucher.effectiveDate ?? voucher.date)}`)
              .join(' · ')}
            {postDated.length > 3 ? ` · +${postDated.length - 3} more` : ''} · keep the period open until the effective
            date passes
          </span>
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="font-serif text-lg">No vouchers in this window.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Widen the date range or post a new voucher.
          </p>
          <a href="#/erp/voucher" className={buttonClasses({ size: 'sm', className: 'mt-4' })}>
            New voucher
          </a>
        </div>
      ) : (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>Date</Th>
              <Th>Voucher</Th>
              <Th>Type</Th>
              <Th>State</Th>
              <Th>Party / account</Th>
              <Th align="right">Taxable</Th>
              <Th align="right">GST</Th>
              <Th align="right">Total</Th>
            </tr>
          </THead>
          <tbody>
            {rows.map((voucher) => (
              <Tr key={voucher.id}>
                <Td mono>{formatShortDate(voucher.date)}</Td>
                <Td>
                  <button
                    type="button"
                    onClick={() => setSelectedId(voucher.id)}
                    className="font-mono text-xs text-primary hover:underline"
                  >
                    {voucher.number}
                  </button>
                </Td>
                <Td>
                  <p className="text-xs">{VOUCHER_META[voucher.type].label}</p>
                  {voucher.deleted ? (
                    <span
                      title={voucher.deleteReason}
                      className="mt-0.5 inline-flex rounded-sm border border-brand-red/40 bg-brand-red/[0.08] px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-red"
                    >
                      Deleted
                    </span>
                  ) : null}
                  {/* P-061 — the entry is in the book but not in the accounts. */}
                  {voucher.optional ? (
                    <span
                      title="Optional entry — numbered and visible, but it moves no ledger, no party balance and no return (P-061)"
                      className="mt-0.5 ml-1 inline-flex rounded-sm border border-border bg-muted px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground"
                    >
                      Optional
                    </span>
                  ) : null}
                  {detailed && !voucher.deleted && VOUCHER_META[voucher.type].posting === false ? (
                    <span className="mt-0.5 inline-flex rounded-sm border border-brand-amber/40 bg-brand-amber/[0.08] px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-amber">
                      Document
                    </span>
                  ) : null}
                </Td>
                <Td>
                  {(() => {
                    const current = stateOf.get(voucher.id) ?? 'draft';
                    const alters = alterationCount(voucher);
                    return (
                      <>
                        <span
                          title={`${lifecycleRule(current).means} · ${lifecycleRule(current).allowed}`}
                          className={`inline-flex rounded-sm border px-1 font-mono text-[9px] uppercase tracking-[0.1em] ${STATE_TONE[current]}`}
                        >
                          {STATE_LABEL[current]}
                        </span>
                        {alters ? (
                          <p className="mt-0.5 font-mono text-[9px] text-muted-foreground" title={`${alters} alteration(s) — open the diff (UI-354)`}>
                            {alters} alter{alters > 1 ? 's' : ''}
                          </p>
                        ) : null}
                        {/* P-063 and P-062 — the two dates that make a voucher more than its entry date. */}
                        {isPostDatedVoucher(voucher, today) ? (
                          <p
                            className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-[9px] text-primary"
                            title={`Effective ${formatDate(voucher.effectiveDate ?? voucher.date)} — post-dated entry (P-063)`}
                          >
                            <CalendarClock className="size-2.5" />
                            eff {formatShortDate(voucher.effectiveDate ?? voucher.date)}
                          </p>
                        ) : null}
                        {voucher.reversesOn ? (
                          <p
                            className="mt-0.5 font-mono text-[9px] text-muted-foreground"
                            title={
                              voucher.reversedBy
                                ? `Unwound on ${voucher.reversesOn} by a mirror journal (P-062)`
                                : `Auto-reverses on ${voucher.reversesOn} — reversal still to be posted (P-062)`
                            }
                          >
                            <Undo2 className="mr-0.5 inline size-2.5" />
                            {voucher.reversedBy ? 'reversed' : `rev ${formatShortDate(voucher.reversesOn)}`}
                          </p>
                        ) : null}
                        {voucher.attachments?.length ? (
                          <p className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-[9px] text-muted-foreground">
                            <Paperclip className="size-2.5" />
                            {voucher.attachments.length}
                          </p>
                        ) : null}
                      </>
                    );
                  })()}
                </Td>
                <Td>
                  <p className="text-xs">{voucher.partyName}</p>
                  {detailed ? (
                    <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                      {voucher.partyGstin || 'Unregistered'}
                    </p>
                  ) : null}
                </Td>
                <Td align="right" mono>
                  {formatINR(voucher.subtotal)}
                </Td>
                <Td align="right" mono>
                  {formatINR(voucher.cgst + voucher.sgst + voucher.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINR(voucher.total)}
                </Td>
              </Tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-muted/50">
              <Td className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {countOf(rows.length, 'voucher')}
              </Td>
              <Td />
              <Td />
              <Td />
              <Td />
              <Td align="right" mono>
                {formatINR(rows.reduce((sum, voucher) => sum + voucher.subtotal, 0))}
              </Td>
              <Td align="right" mono>
                {formatINR(
                  rows.reduce(
                    (sum, voucher) => sum + voucher.cgst + voucher.sgst + voucher.igst,
                    0,
                  ),
                )}
              </Td>
              <Td align="right" mono className="font-medium">
                {formatINR(total)}
              </Td>
            </tr>
          </tfoot>
        </Table>
      )}

      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelectedId(null)}
        title={selected?.number ?? 'Voucher'}
        description={
          selected
            ? `${VOUCHER_META[selected.type].label} · ${formatDate(selected.date)}`
            : undefined
        }
        size="lg"
        footer={
          selected ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => printVoucherFor(dataset, client, selected)}
              >
                <Printer className="size-3.5" />
                Print
              </Button>
              <a
                href={mailtoLink({
                  subject: `${VOUCHER_META[selected.type].label} ${selected.number}`,
                  body: shareText,
                })}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                <Mail className="size-3.5" />
                Email
              </a>
              <Button variant="secondary" size="sm" onClick={sendWhatsApp} disabled={sharingPdf}>
                <MessageCircle className="size-3.5" />
                {sharingPdf ? 'Preparing PDF…' : 'WhatsApp · PDF'}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setSelectedId(null)}>
                Close
              </Button>
            </>
          ) : undefined
        }
      >
        {selected ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-3 sm:grid-cols-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Party / account
                </p>
                <p className="mt-0.5 text-sm">{selected.partyName}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  GSTIN
                </p>
                <p className="mt-0.5 font-mono text-xs">{selected.partyGstin || 'Unregistered'}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Narration
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">{selected.narration || '—'}</p>
              </div>
            </div>

            {(() => {
              const current = deriveState(dataset, selected, today);
              const rule = lifecycleRule(current);
              const ops = gateOperations(allowedOperations(current, { canApprove }), workingAs);
              const gate = canDelete(dataset, selected, today);
              const lock = periodLockGate(dataset, selected.date);
              return (
                <div className="space-y-2.5 rounded-sm border border-border bg-card px-3.5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex rounded-sm border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] ${STATE_TONE[current]}`}
                    >
                      {STATE_LABEL[current]}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {rule.means} · {rule.sourceRef}
                    </span>
                    {lock.blocked ? (
                      <span className="inline-flex items-center gap-1 rounded-sm border border-brand-red/40 bg-brand-red/[0.08] px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-red">
                        <Lock className="size-2.5" />
                        {lock.mode} lock
                      </span>
                    ) : null}
                    {!gate.ok && !lock.blocked ? (
                      <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-amber">
                        delete blocked · void offered
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Allowed here: {rule.allowed} · In reports: {rule.inReports} · In returns: {rule.inReturns}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openAlter(selected)}
                      disabled={!ops.edit}
                      title={ops.edit ? 'UI-353 — reopen in the entry screen with the reason captured' : lifecycleRule(current).allowed}
                    >
                      <Pencil className="size-3.5" />
                      Alter
                    </Button>
                    {selected.status === 'posted' ? (
                      <Button variant="secondary" size="sm" onClick={() => flipPosting(selected, 'unpost')} disabled={!ops.unpost}>
                        <Undo2 className="size-3.5" />
                        Unpost
                      </Button>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => flipPosting(selected, 'post')} disabled={!ops.post}>
                        <Check className="size-3.5" />
                        Post
                      </Button>
                    )}
                    {ops.submit && selected.status !== 'approval' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={async () => {
                          dispatch({
                            type: 'voucher/alter',
                            clientId: client.id,
                            voucher: { ...selected, status: 'approval' },
                            actor: workingAs?.name || client.ownerName || 'Author',
                            // P-105 — a queue move, not an edit. Logged as a submission so the
                            // conduct summary never reads heavy approval use as book-tampering.
                            submission: true,
                          });
                          await flushCloudWithin();
                          toast(`${selected.number} submitted for approval — it drops out of the return until someone signs it (§17.3)`, 'success');
                          setSelectedId(null);
                        }}
                      >
                        <ShieldCheck className="size-3.5" />
                        Submit
                      </Button>
                    ) : null}
                    {ops.approve ? (
                      <>
                        <Button size="sm" onClick={() => decide(selected, 'approved')}>
                          <Check className="size-3.5" />
                          Approve
                        </Button>
                        <Button variant="destructive" size="sm" onClick={() => setRejecting(selected)}>
                          <X className="size-3.5" />
                          Reject
                        </Button>
                      </>
                    ) : null}
                    <Button variant="secondary" size="sm" onClick={() => repeatVoucher(selected)} disabled={!ops.repeat}>
                      <Repeat className="size-3.5" />
                      Copy
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        setRemoving({ voucher: selected, mode: gate.ok ? 'delete' : 'void' });
                        setReason('');
                      }}
                      disabled={!ops.delete && !ops.void}
                      title={gate.ok ? 'UI-352 — reason is mandatory' : gate.reasons[0]}
                    >
                      <Trash2 className="size-3.5" />
                      {gate.ok ? 'Delete' : 'Void'}
                    </Button>
                  </div>
                  {selected.history?.length ? (
                    <div>
                      <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                        <History className="size-3" />
                        Lifecycle · {selected.history.length} transition(s)
                      </p>
                      <ul className="mt-1.5 divide-y divide-border rounded-sm border border-border">
                        {selected.history
                          .slice()
                          .reverse()
                          .map((entry, index) => (
                            <li key={`${entry.at}-${index}`} className="flex items-start gap-2 px-3 py-1.5 text-[11px]">
                              <span className="font-mono text-[9px] uppercase text-muted-foreground">{entry.action}</span>
                              <span className="flex-1">{entry.detail}</span>
                              <span className="shrink-0 font-mono text-[9px] text-muted-foreground">
                                {entry.by} · {formatDate(entry.at.slice(0, 10))}
                              </span>
                            </li>
                          ))}
                      </ul>
                    </div>
                  ) : null}
                  {selected.allocations?.length ? (
                    <p className="font-mono text-[10px] text-muted-foreground">
                      Allocations ·{' '}
                      {selected.allocations
                        .map((row) => `${row.refNumber} ${formatINR(row.amount)}`)
                        .join(' · ')}
                    </p>
                  ) : null}
                  {selected.attachments?.length ? (
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Attachments</p>
                      <ul className="mt-1 space-y-1">
                        {selected.attachments.map((file) => (
                          <li key={file.id} className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate">
                              <Paperclip className="mr-1 inline size-3" />
                              {file.name}
                            </span>
                            <span className="shrink-0 font-mono text-[9px] text-muted-foreground">
                              {(file.size / 1024).toFixed(0)} KB · {file.addedBy}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {selected.lines.length > 0 ? (
              <Table minWidth={620}>
                <THead>
                  <tr>
                    <Th>Item / ledger</Th>
                    <Th align="right">Qty</Th>
                    <Th align="right">Rate</Th>
                    <Th align="right">GST %</Th>
                    <Th align="right">Taxable</Th>
                    <Th align="right">Amount</Th>
                  </tr>
                </THead>
                <tbody>
                  {selected.lines.map((line, index) => (
                    <Tr key={`${selected.id}-line-${index}`}>
                      <Td>
                        <p className="text-xs">{line.ledgerName || '—'}</p>
                        {line.hsn ? (
                          <p className="font-mono text-[9px] text-muted-foreground">
                            HSN {line.hsn}
                            {line.unit ? ` · ${line.unit}` : ''}
                          </p>
                        ) : null}
                      </Td>
                      <Td align="right" mono>
                        {line.quantity ?? '—'}
                      </Td>
                      <Td align="right" mono>
                        {line.rate ? formatINRDecimal(line.rate) : '—'}
                      </Td>
                      <Td align="right" mono>
                        {line.gstRate}%
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(line.taxable)}
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(line.taxable + (line.taxable * line.gstRate) / 100)}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : null}

            <div className="ml-auto max-w-xs space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="font-mono tabular-nums">{formatINRDecimal(selected.subtotal)}</span>
              </div>
              {selected.cgst ? (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">CGST</span>
                  <span className="font-mono tabular-nums">{formatINRDecimal(selected.cgst)}</span>
                </div>
              ) : null}
              {selected.sgst ? (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">SGST</span>
                  <span className="font-mono tabular-nums">{formatINRDecimal(selected.sgst)}</span>
                </div>
              ) : null}
              {selected.igst ? (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">IGST</span>
                  <span className="font-mono tabular-nums">{formatINRDecimal(selected.igst)}</span>
                </div>
              ) : null}
              <div className="flex justify-between border-t border-border pt-1.5 text-sm font-medium">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatINRDecimal(selected.total)}</span>
              </div>
            </div>

            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Ledger postings
              </p>
              {postings.length === 0 ? (
                <p className="mt-1.5 rounded-sm border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                  Non-posting document. Convert it to a tax invoice from Orders &amp; challans
                  to affect ledgers and stock.
                </p>
              ) : (
                <ul className="mt-1.5 divide-y divide-border rounded-sm border border-border">
                  {postings.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                      <span className="truncate">{entry.ledgerName}</span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                        Dr {formatINR(entry.debit)} · Cr {formatINR(entry.credit)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Dialog>
      <Dialog
        open={Boolean(removing)}
        onClose={() => {
          setRemoving(null);
          setReason('');
        }}
        title={removing?.mode === 'void' ? `Void ${removing?.voucher.number}` : `Delete ${removing?.voucher.number ?? ''}`}
        description={
          removing?.mode === 'void'
            ? 'The number stays in the document register with its reason — a vanished number is an audit finding, a voided number is an explanation (SPEC-123).'
            : 'The books forget the voucher; the register and the audit trail keep the tombstone and the reason (UI-352 / P-204).'
        }
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRemoving(null);
                setReason('');
              }}
            >
              Cancel
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmRemove}>
              <Trash2 className="size-3.5" />
              {removing?.mode === 'void' ? 'Void document' : 'Delete voucher'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {removing && !canDelete(dataset, removing.voucher, today).ok ? (
            <div className="rounded-sm border border-brand-red/40 bg-brand-red/[0.07] px-3 py-2">
              <p className="text-[11px] font-medium text-brand-red">Delete is refused here (SPEC-123)</p>
              {canDelete(dataset, removing.voucher, today).reasons.map((line) => (
                <p key={line} className="text-[11px] text-muted-foreground">
                  · {line}
                </p>
              ))}
            </div>
          ) : null}
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Reason — mandatory and searchable
            </span>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="mt-1"
              placeholder="Entered twice — same bill as SAL-41"
            />
          </label>
          <p className="text-[11px] text-muted-foreground">
            {deleteReasonProblem(reason) ?? 'The reason is written to the voucher history, the audit trail and the document register.'}
          </p>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(rejecting)}
        onClose={() => setRejecting(null)}
        title={`Reject ${rejecting?.number ?? ''}`}
        description="A rejection returns the voucher to the author as a draft; the note is what they edit against (TC-062)."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button variant="destructive" size="sm" onClick={() => rejecting && decide(rejecting, 'rejected')}>
              <X className="size-3.5" />
              Send back
            </Button>
          </>
        }
      >
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Approver note</span>
          <Input
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            className="mt-1"
            placeholder="GST rate should be 12%, not 18% — re-check the item master"
          />
        </label>
      </Dialog>
    </div>
  );
}
