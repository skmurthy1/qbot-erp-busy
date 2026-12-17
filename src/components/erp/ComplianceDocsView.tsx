import {
  Download,
  FileCheck2,
  Layers,
  Plus,
  ReceiptText,
  ShieldCheck,
  Truck,
  XOctagon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import {
  EINVOICE_CANCEL_REASONS,
  EINVOICE_CANCEL_WINDOW_HOURS,
  EWB_EXCEPTIONAL_KM_PER_DAY,
  EWB_KM_PER_DAY,
  EWAY_CANCEL_REASONS,
  EWAY_EXTENSION_REASONS,
  eInvoiceCancelBlock,
  eInvoiceWindowLeft,
  eWayBillState,
  eWayDaysLeft,
  eWaySetBlock,
  eWayValidityDays,
  isVehicleNumber,
  normaliseVehicle,
  reasonLabel,
} from '@/lib/complianceDocs';
import { activeVouchers } from '@/lib/dataset';
import { formatDate, formatDateTime, monthBounds, nowISO } from '@/lib/date';
import { filingCalendar, fiscalYearStartYear } from '@/lib/gstFiling';
import { eInvoiceQueue } from '@/lib/gstReturns';
import { formatINR } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-140 / P-142 / P-143 — the compliance documents a goods invoice carries.
 *
 * The GST return screen already shows the queue, but it stops at "eligible". The
 * work an operator actually does with these documents is what lives here: capture
 * the acknowledgement the IRP returns, withdraw one that was keyed wrong, give a
 * lorry that broke down a few more days, cancel a bill that was generated twice,
 * and put eight invoices on one consolidated set instead of typing eight numbers.
 *
 * CloudBills does not talk to the portal. The numbers here are deterministic stand-ins
 * for IRN, ACK and e-way bill numbers — enough for the books and the print to carry
 * a real document trail, and the rules that refuse an edit are the portal's own:
 * an IRN is withdrawable for 24 hours, a lapsed e-way bill cannot be extended, and
 * a consolidated set carries one consignee.
 */

type TabId = 'einvoice' | 'eway' | 'sets';

type DialogKind =
  | { kind: 'generate'; voucher: Voucher }
  | { kind: 'extend'; voucher: Voucher }
  | { kind: 'cancelBill'; voucher: Voucher }
  | { kind: 'cancelIrn'; voucher: Voucher }
  | null;

const STATE_CLASS = {
  active: 'text-brand-green',
  expired: 'text-brand-amber',
  cancelled: 'text-brand-red',
} as const;

const STATE_LABEL = {
  active: 'Valid',
  expired: 'Lapsed',
  cancelled: 'Cancelled',
} as const;

function quote(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function ComplianceDocsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('einvoice');
  const [month, setMonth] = useState<string>(() => today.slice(0, 7));
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [vehicle, setVehicle] = useState('');
  const [distance, setDistance] = useState('');
  const [exceptional, setExceptional] = useState(false);
  const [reason, setReason] = useState('');
  const [remarks, setRemarks] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [setParty, setSetParty] = useState('');
  const [setTo, setSetTo] = useState(today);

  const may = can('gst.file');
  const actor = operator?.name || client.ownerName || 'Author';
  const now = useMemo(() => nowISO(), [dataset]);

  const calendar = useMemo(
    () => filingCalendar(dataset, fiscalYearStartYear(today), today),
    [dataset, today],
  );
  const range = useMemo(() => {
    if (month === 'all') return { from: dataset.period.from, to: dataset.period.to };
    return monthBounds(`${month}-01` as ISODate);
  }, [month, dataset.period.from, dataset.period.to]);

  const queue = useMemo(() => eInvoiceQueue(dataset, range.from, range.to), [dataset, range]);
  const issued = queue.filter((row) => row.status === 'generated');
  const cancelledIrn = queue.filter((row) => row.status === 'cancelled');
  const waiting = queue.length - issued.length - cancelledIrn.length;

  const billed = useMemo(() => {
    return activeVouchers(dataset)
      .filter((voucher) => voucher.date >= range.from && voucher.date <= range.to)
      .filter((voucher) => voucher.type === 'sales' || voucher.type === 'delivery_challan');
  }, [dataset, range]);

  const withBill = billed.filter((voucher) => voucher.ewayBill);
  const withoutBill = billed.filter((voucher) => !voucher.ewayBill);
  const liveBills = withBill.filter(
    (voucher) => eWayBillState(voucher.ewayBill as NonNullable<Voucher['ewayBill']>, today) === 'active',
  );
  const sets = dataset.ewaySets.filter((set) => set.to >= range.from && set.from <= range.to);

  /* ------------------------------------------------------------------ */

  const guard = (): boolean => {
    if (may) return true;
    toast(`${operator?.name ?? 'This operator'} may not change compliance documents (P-210).`, 'error');
    return false;
  };

  const openDialog = (next: Exclude<DialogKind, null>) => {
    setReason('');
    setRemarks('');
    setDistance('');
    setExceptional(false);
    setVehicle(next.kind === 'generate' ? next.voucher.ewayBill?.vehicle ?? '' : '');
    setDialog(next);
  };

  const issueIrn = (voucher: Voucher) => {
    if (!guard()) return;
    dispatch({ type: 'gst/eInvoiceIssue', clientId: client.id, voucherId: voucher.id, actor });
    toast(`Acknowledgement captured for ${voucher.number}`, 'success');
  };

  const submitCancelIrn = (voucher: Voucher) => {
    const ack = voucher.einvoice;
    if (!ack) return;
    const block = eInvoiceCancelBlock(ack, now, reason);
    if (block) {
      toast(block, 'error');
      return;
    }
    dispatch({
      type: 'gst/eInvoiceCancel',
      clientId: client.id,
      voucherId: voucher.id,
      reason,
      remarks,
      actor,
    });
    toast(`IRN for ${voucher.number} cancelled · ${reasonLabel(EINVOICE_CANCEL_REASONS, reason)}`, 'success');
    setDialog(null);
  };

  const submitGenerate = (voucher: Voucher) => {
    if (!isVehicleNumber(vehicle)) {
      toast('Enter a valid vehicle number, e.g. TN09AB1234', 'error');
      return;
    }
    const km = Number(distance) || 0;
    dispatch({
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: voucher.id,
      vehicle: normaliseVehicle(vehicle),
      distanceKm: km,
      exceptional,
      actor,
    });
    const days = eWayValidityDays(km, exceptional);
    toast(`e-Way bill generated · ${days} day${days === 1 ? '' : 's'} of validity`, 'success');
    setDialog(null);
  };

  const submitExtend = (voucher: Voucher) => {
    dispatch({
      type: 'gst/ewayExtend',
      clientId: client.id,
      voucherId: voucher.id,
      reason,
      distanceKm: Number(distance) || 0,
      vehicle: vehicle.trim() ? normaliseVehicle(vehicle) : undefined,
      actor,
    });
    toast(`Part II update recorded for ${voucher.number}`, 'success');
    setDialog(null);
  };

  const submitCancelBill = (voucher: Voucher) => {
    dispatch({
      type: 'gst/ewayCancel',
      clientId: client.id,
      voucherId: voucher.id,
      reason,
      remarks,
      actor,
    });
    toast(`e-Way bill for ${voucher.number} cancelled`, 'success');
    setDialog(null);
  };

  /** Invoices that can join a set: billed, uncancelled, and belonging to the chosen party. */
  const setCandidates = useMemo(() => {
    const party = setParty;
    if (!party) return [];
    return liveBills.filter((voucher) => (voucher.partyGstin || voucher.partyName).trim() === party);
  }, [liveBills, setParty]);

  const setParties = useMemo(() => {
    const map = new Map<string, { label: string; count: number; value: number }>();
    liveBills.forEach((voucher) => {
      const key = (voucher.partyGstin || voucher.partyName).trim();
      const entry = map.get(key) ?? { label: voucher.partyName, count: 0, value: 0 };
      entry.count += 1;
      entry.value += Number(voucher.total) || 0;
      map.set(key, entry);
    });
    return Array.from(map.entries())
      .map(([key, entry]) => ({ key, ...entry }))
      .sort((left, right) => right.count - left.count);
  }, [liveBills]);

  const submitSet = () => {
    const members = setCandidates.filter((voucher) => picked.includes(voucher.id));
    const block = eWaySetBlock(members);
    if (block) {
      toast(block, 'error');
      return;
    }
    if (!isVehicleNumber(vehicle)) {
      toast('Enter a valid vehicle number for the consignment.', 'error');
      return;
    }
    dispatch({
      type: 'ewaySet/add',
      clientId: client.id,
      voucherIds: members.map((voucher) => voucher.id),
      vehicle: normaliseVehicle(vehicle),
      from: range.from,
      to: setTo >= range.from ? setTo : range.to,
      actor,
    });
    toast(`Consolidated e-way bill generated for ${members.length} invoices`, 'success');
    setPicked([]);
    setVehicle('');
  };

  const exportRegister = () => {
    const head = [
      'Document',
      'Invoice',
      'Date',
      'Party',
      'Value',
      'Number',
      'State',
      'Valid to',
      'Vehicle',
      'Updates',
    ];
    const lines = [
      ...queue.map((row) => [
        'e-Invoice',
        row.voucher.number,
        row.voucher.date,
        row.voucher.partyName,
        row.voucher.total,
        row.irn || row.voucher.einvoice?.ackNumber || '',
        row.status,
        '',
        '',
        row.voucher.einvoice?.cancelledAt ? reasonLabel(EINVOICE_CANCEL_REASONS, row.voucher.einvoice.cancelReason ?? '') : '',
      ]),
      ...withBill.map((voucher) => {
        const bill = voucher.ewayBill as NonNullable<Voucher['ewayBill']>;
        return [
          'e-Way bill',
          voucher.number,
          voucher.date,
          voucher.partyName,
          voucher.total,
          bill.number,
          eWayBillState(bill, today),
          bill.validUntil,
          bill.vehicle,
          String(bill.extensions?.length ?? 0),
        ];
      }),
      ...dataset.ewaySets.map((set) => [
        'Consolidated set',
        `${set.voucherIds.length} invoices`,
        set.from,
        set.partyName,
        set.totalValue,
        set.number,
        set.cancelledAt ? 'cancelled' : set.validUntil >= today ? 'active' : 'expired',
        set.validUntil,
        set.vehicle,
        '',
      ]),
    ];
    const csv = [head, ...lines].map((row) => row.map(quote).join(',')).join('\n');
    downloadText(`nexora-compliance-${range.from}-to-${range.to}.csv`, `${csv}\n`, 'text/csv');
    toast(`${lines.length} compliance documents exported.`, 'success');
  };

  /* ------------------------------------------------------------------ */

  const dialogVoucher = dialog?.voucher ?? null;
  const dialogBill = dialogVoucher?.ewayBill;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Invoices to e-invoice" value={String(queue.length)} note="Rule 46 · ₹50,000 and above" />
        <KpiCard label="IRNs held" value={String(issued.length)} note={`${waiting} still awaiting`} />
        <KpiCard label="e-Way bills valid" value={String(liveBills.length)} note={`${withBill.length} issued in range`} />
        <KpiCard label="Consolidated sets" value={String(sets.length)} note="Multiple invoices, one vehicle" />
      </div>

      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3.5">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Period
              </span>
              <Select
                value={month}
                onChange={(event) => setMonth(event.target.value)}
                className="mt-1 h-9 text-xs"
                aria-label="Compliance period"
              >
                <option value="all">Full year · {formatDate(dataset.period.from)} – {formatDate(dataset.period.to)}</option>
                {calendar.map((entry) => (
                  <option key={entry.period} value={entry.period}>
                    {entry.label}
                  </option>
                ))}
              </Select>
            </label>
            <p className="pb-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {client.businessName}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={exportRegister}>
            <Download className="size-3.5" />
            Export register
          </Button>
        </div>

        <Tabs
          ariaLabel="Compliance documents"
          value={tab}
          onChange={(id) => setTab(id as TabId)}
          className="px-4 pt-2"
          items={[
            { id: 'einvoice', label: 'e-Invoice', count: queue.length },
            { id: 'eway', label: 'e-Way bills', count: withBill.length },
            { id: 'sets', label: 'Consolidated sets', count: dataset.ewaySets.length },
          ]}
        />

        {tab === 'einvoice' ? (
          <div className="px-4 py-4">
            <Table minWidth={1040}>
              <THead>
                <tr>
                  <Th>Invoice</Th>
                  <Th>Date</Th>
                  <Th>Buyer</Th>
                  <Th align="right">Value</Th>
                  <Th>IRN</Th>
                  <Th>24-hour window</Th>
                  <Th align="right">Action</Th>
                </tr>
              </THead>
              <tbody>
                {queue.length === 0 ? (
                  <tr>
                    <Td colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                      No B2B invoice of ₹50,000 or more falls in this period.
                    </Td>
                  </tr>
                ) : (
                  queue.map((row) => {
                    const ack = row.voucher.einvoice;
                    const left = ack ? eInvoiceWindowLeft(ack, now) : null;
                    return (
                      <Tr key={row.voucher.id}>
                        <Td mono>{row.voucher.number}</Td>
                        <Td mono>{formatDate(row.voucher.date)}</Td>
                        <Td>
                          <p className="text-xs">{row.voucher.partyName}</p>
                          <p className="font-mono text-[9px] text-muted-foreground">
                            {row.voucher.partyGstin}
                          </p>
                        </Td>
                        <Td align="right" mono>
                          {formatINR(row.voucher.total)}
                        </Td>
                        <Td>
                          {ack ? (
                            <div>
                              <p className="max-w-[16rem] truncate font-mono text-[10px]" title={ack.irn}>
                                {ack.irn.slice(0, 24)}…
                              </p>
                              <p className="font-mono text-[9px] text-muted-foreground">
                                ACK {ack.ackNumber}
                                {ack.cancelledAt
                                  ? ` · cancelled ${formatDateTime(ack.cancelledAt)}`
                                  : ''}
                              </p>
                            </div>
                          ) : (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              not issued
                            </span>
                          )}
                        </Td>
                        <Td>
                          {left === null ? (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          ) : row.voucher.einvoice?.cancelledAt ? (
                            <span className="text-[11px] text-brand-red">
                              {reasonLabel(EINVOICE_CANCEL_REASONS, row.voucher.einvoice.cancelReason ?? '')}
                            </span>
                          ) : (
                            <span
                              className={cn(
                                'text-[11px]',
                                left > 0 ? 'text-brand-green' : 'text-brand-amber',
                              )}
                            >
                              {left > 0 ? `${Math.floor(left)}h left to withdraw` : 'withdrawal closed'}
                            </span>
                          )}
                        </Td>
                        <Td align="right">
                          {!ack ? (
                            <Button variant="secondary" size="sm" onClick={() => issueIrn(row.voucher)}>
                              <FileCheck2 className="size-3.5" />
                              Capture IRN
                            </Button>
                          ) : !row.voucher.einvoice?.cancelledAt ? (
                            <Button variant="link" size="sm" onClick={() => openDialog({ kind: 'cancelIrn', voucher: row.voucher })}>
                              Cancel IRN
                            </Button>
                          ) : (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              closed
                            </span>
                          )}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </tbody>
            </Table>
            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
              Capture IRN records the acknowledgement you got on the portal, so the books and the
              printed invoice carry the same number. It does not send anything anywhere. A
              withdrawal is open for {EINVOICE_CANCEL_WINDOW_HOURS} hours; after that the correction
              is a credit note. {cancelledIrn.length > 0 ? `${cancelledIrn.length} cancelled in range.` : ''}
            </p>
          </div>
        ) : null}

        {tab === 'eway' ? (
          <div className="space-y-4 px-4 py-4">
            <Table minWidth={1060}>
              <THead>
                <tr>
                  <Th>Invoice</Th>
                  <Th>e-Way bill</Th>
                  <Th>Vehicle</Th>
                  <Th align="right">Distance</Th>
                  <Th>Valid to</Th>
                  <Th>State</Th>
                  <Th align="right">Action</Th>
                </tr>
              </THead>
              <tbody>
                {withBill.length === 0 ? (
                  <tr>
                    <Td colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                      No e-way bill has been generated for a document in this period.
                    </Td>
                  </tr>
                ) : (
                  withBill.map((voucher) => {
                    const bill = voucher.ewayBill as NonNullable<Voucher['ewayBill']>;
                    const billState = eWayBillState(bill, today);
                    const days = eWayDaysLeft(bill, today);
                    return (
                      <Tr key={voucher.id}>
                        <Td mono>{voucher.number}</Td>
                        <Td mono>{bill.number}</Td>
                        <Td mono>
                          {bill.vehicle}
                          {bill.extensions?.length ? (
                            <span className="ml-1 font-mono text-[9px] text-muted-foreground">
                              +{bill.extensions.length}
                            </span>
                          ) : null}
                        </Td>
                        <Td align="right" mono>
                          {bill.distanceKm ? `${bill.distanceKm} km` : '—'}
                        </Td>
                        <Td mono>
                          {formatDate(bill.validUntil)}
                          {days !== null ? (
                            <span className="ml-1 font-mono text-[9px] text-muted-foreground">
                              {days === 0 ? 'last day' : `${days}d`}
                            </span>
                          ) : null}
                        </Td>
                        <Td>
                          <span className={cn('text-xs', STATE_CLASS[billState])}>
                            {STATE_LABEL[billState]}
                            {bill.cancelReason
                              ? ` · ${reasonLabel(EWAY_CANCEL_REASONS, bill.cancelReason)}`
                              : ''}
                          </span>
                        </Td>
                        <Td align="right">
                          <div className="flex justify-end gap-2">
                            {billState === 'active' ? (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() => openDialog({ kind: 'extend', voucher })}
                              >
                                Extend
                              </Button>
                            ) : null}
                            {billState !== 'cancelled' ? (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() => openDialog({ kind: 'cancelBill', voucher })}
                              >
                                Cancel
                              </Button>
                            ) : null}
                          </div>
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </tbody>
            </Table>

            {withoutBill.length ? (
              <div className="rounded-sm border border-dashed border-border px-4 py-3">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  <Truck className="size-3" />
                  Awaiting an e-way bill
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {withoutBill.slice(0, 12).map((voucher) => (
                    <Button
                      key={voucher.id}
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (!guard()) return;
                        openDialog({ kind: 'generate', voucher });
                      }}
                    >
                      <Plus className="size-3" />
                      {voucher.number} · {formatINR(voucher.total)}
                    </Button>
                  ))}
                  {withoutBill.length > 12 ? (
                    <span className="self-center text-[11px] text-muted-foreground">
                      +{withoutBill.length - 12} more
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-sm border border-border bg-card px-4 py-3">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  <ShieldCheck className="size-3" />
                  Rule 138A validity
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  One day for the first {EWB_KM_PER_DAY} km and one more for every {EWB_KM_PER_DAY} km
                  or part of it. {EWB_EXCEPTIONAL_KM_PER_DAY} km blocks for handloom, cold chain and
                  the other exceptional categories. A bill extended before it lapses keeps the days
                  already granted — the new distance is added to the existing end date.
                </p>
              </div>
              <div className="rounded-sm border border-border bg-card px-4 py-3">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  <ReceiptText className="size-3" />
                  Quick check
                </p>
                <div className="mt-2 flex items-end gap-2">
                  <Field label="Distance km" className="w-32">
                    <Input
                      type="number"
                      min={0}
                      value={distance}
                      onChange={(event) => setDistance(event.target.value)}
                      className="font-mono text-xs"
                    />
                  </Field>
                  <p className="pb-2 text-xs text-muted-foreground">
                    {Number(distance) || 0} km ={' '}
                    <span className="font-mono text-foreground">
                      {eWayValidityDays(Number(distance) || 0, exceptional)} day
                      {eWayValidityDays(Number(distance) || 0, exceptional) === 1 ? '' : 's'}
                    </span>{' '}
                    <button
                      type="button"
                      onClick={() => setExceptional((value) => !value)}
                      className="font-mono text-[10px] uppercase tracking-[0.12em] text-brand-red hover:underline"
                    >
                      {exceptional ? 'exceptional' : 'normal'}
                    </button>
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {tab === 'sets' ? (
          <div className="space-y-4 px-4 py-4">
            <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
              <div className="rounded-sm border border-border bg-card">
                <p className="border-b border-border px-4 py-2.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Build a set
                </p>
                <div className="space-y-3 px-4 py-3">
                  <Field label="Consignee" hint="A consolidated set carries one consignee.">
                    <Select
                      value={setParty}
                      onChange={(event) => {
                        setSetParty(event.target.value);
                        setPicked([]);
                      }}
                      className="h-9 text-xs"
                    >
                      <option value="">Choose a party with valid e-way bills…</option>
                      {setParties.map((party) => (
                        <option key={party.key} value={party.key}>
                          {party.label} · {party.count} bills · {formatINR(party.value)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {setParty ? (
                    <div className="space-y-1.5">
                      {setCandidates.map((voucher) => (
                        <label
                          key={voucher.id}
                          className="flex cursor-pointer items-center gap-2 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={picked.includes(voucher.id)}
                            onChange={(event) =>
                              setPicked((current) =>
                                event.target.checked
                                  ? [...current, voucher.id]
                                  : current.filter((id) => id !== voucher.id),
                              )
                            }
                            className="size-3.5 accent-[var(--color-brand-red)]"
                          />
                          <span className="font-mono text-[11px]">{voucher.number}</span>
                          <span className="text-muted-foreground">
                            {formatDate(voucher.date)} · {formatINR(voucher.total)}
                          </span>
                          <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                            {voucher.ewayBill?.validUntil}
                          </span>
                        </label>
                      ))}
                      {setCandidates.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          This party has no valid e-way bill in the period.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Vehicle">
                      <Input
                        value={vehicle}
                        onChange={(event) => setVehicle(event.target.value.toUpperCase())}
                        placeholder="TN09AB1234"
                        className="mt-1 font-mono text-xs uppercase"
                      />
                    </Field>
                    <Field label="Journey ends">
                      <Input
                        type="date"
                        value={setTo}
                        onChange={(event) => setSetTo(event.target.value as ISODate)}
                        className="mt-1 font-mono text-xs"
                      />
                    </Field>
                    <div className="flex items-end">
                      <Button
                        onClick={() => {
                          if (!guard()) return;
                          submitSet();
                        }}
                        disabled={picked.length === 0}
                        className="w-full"
                      >
                        <Layers className="size-3.5" />
                        Generate set
                      </Button>
                    </div>
                  </div>
                  {picked.length ? (
                    <p className="text-[11px] text-muted-foreground">
                      {eWaySetBlock(setCandidates.filter((voucher) => picked.includes(voucher.id))) ||
                        `${picked.length} invoice${picked.length === 1 ? '' : 's'} · validity runs to the longest member or ${formatDate(setTo)}, whichever is later.`}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="rounded-sm border border-border bg-card px-4 py-3">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  <XOctagon className="size-3" />
                  Why a set
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Eight invoices on one lorry means eight checks at eight barricades. A consolidated
                  set gives the whole consignment one 16-digit number, valid as long as its longest
                  member. Only invoices that already have their own e-way bill can join, and
                  cancelling the set leaves the invoices themselves alone.
                </p>
              </div>
            </div>

            <Table minWidth={980}>
              <THead>
                <tr>
                  <Th>Set number</Th>
                  <Th>Consignee</Th>
                  <Th align="right">Invoices</Th>
                  <Th align="right">Value</Th>
                  <Th>Vehicle</Th>
                  <Th>Valid to</Th>
                  <Th align="right">Action</Th>
                </tr>
              </THead>
              <tbody>
                {dataset.ewaySets.length === 0 ? (
                  <tr>
                    <Td colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                      No consolidated set has been generated for this company.
                    </Td>
                  </tr>
                ) : (
                  dataset.ewaySets.map((set) => {
                    const setState = set.cancelledAt
                      ? 'cancelled'
                      : set.validUntil >= today
                        ? 'active'
                        : 'expired';
                    return (
                      <Tr key={set.id}>
                        <Td mono>{set.number}</Td>
                        <Td>
                          <p className="text-xs">{set.partyName}</p>
                          <p className="font-mono text-[9px] text-muted-foreground">
                            {formatDate(set.from)} – {formatDate(set.to)}
                          </p>
                        </Td>
                        <Td align="right" mono>
                          {set.voucherIds.length}
                        </Td>
                        <Td align="right" mono>
                          {formatINR(set.totalValue)}
                        </Td>
                        <Td mono>{set.vehicle}</Td>
                        <Td>
                          <span className={cn('font-mono text-[11px]', STATE_CLASS[setState])}>
                            {formatDate(set.validUntil)}
                          </span>
                        </Td>
                        <Td align="right">
                          {setState === 'cancelled' ? (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {reasonLabel(EWAY_CANCEL_REASONS, set.cancelReason ?? '')}
                            </span>
                          ) : (
                            <Button
                              variant="link"
                              size="sm"
                              onClick={() => {
                                if (!guard()) return;
                                dispatch({
                                  type: 'ewaySet/cancel',
                                  clientId: client.id,
                                  setId: set.id,
                                  reason: '2',
                                  actor,
                                });
                                toast(`Set ${set.number} cancelled`, 'success');
                              }}
                            >
                              Cancel set
                            </Button>
                          )}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </tbody>
            </Table>
          </div>
        ) : null}
      </section>

      <Dialog
        open={Boolean(dialog)}
        onClose={() => setDialog(null)}
        title={
          dialog?.kind === 'cancelIrn'
            ? `Cancel IRN · ${dialogVoucher?.number ?? ''}`
            : dialog?.kind === 'extend'
              ? `Part II update · ${dialogBill?.number ?? ''}`
              : dialog?.kind === 'cancelBill'
                ? `Cancel e-way bill · ${dialogBill?.number ?? ''}`
                : `e-Way bill · ${dialogVoucher?.number ?? ''}`
        }
        description={
          dialog?.kind === 'generate'
            ? `${dialogVoucher?.partyName ?? ''} · ${formatINR(dialogVoucher?.total ?? 0)}. Validity follows Rule 138A.`
            : dialog?.kind === 'cancelIrn'
              ? `ACK ${dialogVoucher?.einvoice?.ackNumber ?? ''}. The IRP closes cancellation 24 hours after the IRN.`
              : undefined
        }
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              Close
            </Button>
            {dialog?.kind === 'generate' ? (
              <Button onClick={() => dialogVoucher && submitGenerate(dialogVoucher)}>
                <Truck className="size-3.5" />
                Generate
              </Button>
            ) : null}
            {dialog?.kind === 'extend' ? (
              <Button onClick={() => dialogVoucher && submitExtend(dialogVoucher)}>
                Record Part II
              </Button>
            ) : null}
            {dialog?.kind === 'cancelBill' ? (
              <Button onClick={() => dialogVoucher && submitCancelBill(dialogVoucher)}>
                Cancel bill
              </Button>
            ) : null}
            {dialog?.kind === 'cancelIrn' ? (
              <Button onClick={() => dialogVoucher && submitCancelIrn(dialogVoucher)}>
                Cancel IRN
              </Button>
            ) : null}
          </>
        }
      >
        {dialog?.kind === 'generate' || dialog?.kind === 'extend' ? (
          <div className="space-y-3">
            {dialog.kind === 'generate' ? (
              <Field label="Vehicle number">
                <Input
                  data-autofocus
                  value={vehicle}
                  onChange={(event) => setVehicle(event.target.value.toUpperCase())}
                  placeholder="TN09AB1234"
                  className="mt-1 font-mono text-xs uppercase"
                />
              </Field>
            ) : (
              <Field label="New vehicle" hint="Leave blank when the same lorry continues.">
                <Input
                  value={vehicle}
                  onChange={(event) => setVehicle(event.target.value.toUpperCase())}
                  placeholder={dialogBill?.vehicle ?? ''}
                  className="mt-1 font-mono text-xs uppercase"
                />
              </Field>
            )}
            <Field
              label={dialog.kind === 'extend' ? 'Further distance km' : 'Distance km'}
              hint={`${eWayValidityDays(Number(distance) || 0, exceptional)} day${
                eWayValidityDays(Number(distance) || 0, exceptional) === 1 ? '' : 's'
              } of validity`}
            >
              <Input
                type="number"
                min={0}
                value={distance}
                onChange={(event) => setDistance(event.target.value)}
                placeholder="450"
                className="mt-1 font-mono text-xs"
              />
            </Field>
            {dialog.kind === 'generate' ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={exceptional}
                  onChange={(event) => setExceptional(event.target.checked)}
                  className="size-3.5 accent-[var(--color-brand-red)]"
                />
                Exceptional category — one day per {EWB_EXCEPTIONAL_KM_PER_DAY} km
              </label>
            ) : (
              <Field label="Reason">
                <Select
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className="mt-1 h-9 text-xs"
                >
                  <option value="">Choose a Part II reason…</option>
                  {EWAY_EXTENSION_REASONS.map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
        ) : null}

        {dialog?.kind === 'cancelIrn' || dialog?.kind === 'cancelBill' ? (
          <div className="space-y-3">
            <Field label="Reason">
              <Select
                data-autofocus
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="mt-1 h-9 text-xs"
              >
                <option value="">Choose a portal reason…</option>
                {(dialog.kind === 'cancelIrn' ? EINVOICE_CANCEL_REASONS : EWAY_CANCEL_REASONS).map(
                  (entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.label}
                    </option>
                  ),
                )}
              </Select>
            </Field>
            <Field label="Remarks" hint="Optional. Goes into the audit trail.">
              <Input
                value={remarks}
                onChange={(event) => setRemarks(event.target.value)}
                placeholder="Invoice number keyed transposed"
                className="mt-1 text-xs"
              />
            </Field>
            {dialog.kind === 'cancelIrn' && dialogVoucher?.einvoice ? (
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {eInvoiceCancelBlock(dialogVoucher.einvoice, now, reason || '-1') ||
                  `Window open — ${Math.floor(eInvoiceWindowLeft(dialogVoucher.einvoice, now))} hours left.`}
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
