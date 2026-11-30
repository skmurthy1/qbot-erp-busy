'use client';

// Voucher entry (blueprint UI-30/31): invoice mode for the four GST voucher
// types with live totals computed by the SAME pure engine the server posts
// with (computeVoucherTax); accounting mode for receipt/payment/contra/journal
// with a Dr/Cr balance indicator. The browser computes preview numbers only —
// the server recomputes everything on submit (never trusts client maths).
import { useMemo, useState } from 'react';
import { createVoucherAction, reviseVoucherAction } from '../../actions';
import { computeVoucherTax, taxHeads } from '@/lib/domain/gst';
import { INDIAN_STATES } from '@/lib/domain/states';
import { VOUCHER_META, type Taxability, type VoucherType } from '@/lib/domain/types';
import { formatAmount, round2, toNumber } from '@/lib/domain/money';

export interface LedgerOption {
  id: number;
  name: string;
  group: string;
  gstin: string | null;
  stateCode: string | null;
}
export interface ItemOption {
  id: number;
  name: string;
  gstRate: number;
  cessRate: number;
  taxability: string;
  unitName: string | null;
}

interface InvLine {
  key: number;
  mode: 'item' | 'amount';
  itemId: string;
  ledgerId: string;
  quantity: string;
  rate: string;
  taxable: string;
  gstRate: string;
  cessRate: string;
}

interface AccLine {
  key: number;
  ledgerId: string;
  debit: string;
  credit: string;
}

const POSTING_TYPES = Object.entries(VOUCHER_META)
  .filter(([, meta]) => meta.posting)
  .map(([type, meta]) => ({ type: type as VoucherType, label: meta.label, shortcut: meta.shortcut }));

const GST_TYPES: VoucherType[] = ['sales', 'purchase', 'credit_note', 'debit_note'];

let lineKey = 0;
function blankInvLine(): InvLine {
  lineKey += 1;
  return { key: lineKey, mode: 'item', itemId: '', ledgerId: '', quantity: '', rate: '', taxable: '', gstRate: '18', cessRate: '0' };
}
function blankAccLine(): AccLine {
  lineKey += 1;
  return { key: lineKey, ledgerId: '', debit: '', credit: '' };
}

export interface InitialInvoiceLine {
  itemId?: string;
  ledgerId?: string;
  quantity?: string;
  rate?: string;
  taxable?: string;
  gstRate?: string;
  cessRate?: string;
}
export interface InitialLedgerLine {
  ledgerId: string;
  debit: string;
  credit: string;
}
export interface VoucherInitialState {
  date: string;
  refNumber: string;
  narration: string;
  partyId: string;
  placeOfSupply: string;
  invoiceLines: InitialInvoiceLine[];
  ledgerLines: InitialLedgerLine[];
}

export default function VoucherForm({
  code,
  initialType,
  today,
  firmStateCode,
  firmIsUtgst,
  ledgers,
  items,
  rates,
  mode = 'create',
  voucherId,
  initial,
  initialReason = '',
}: {
  code: string;
  initialType: VoucherType;
  today: string;
  firmStateCode: string;
  firmIsUtgst: boolean;
  ledgers: LedgerOption[];
  items: ItemOption[];
  rates: number[];
  /** edit re-posts an existing voucher (needs voucherId + a reason). */
  mode?: 'create' | 'edit';
  voucherId?: number;
  initial?: VoucherInitialState;
  /** Keeps the typed reason after a rejected submit. */
  initialReason?: string;
}) {
  const editing = mode === 'edit';
  const [type, setType] = useState<VoucherType>(initialType);
  const [date, setDate] = useState(initial?.date ?? today);
  const [refNumber, setRefNumber] = useState(initial?.refNumber ?? '');
  const [narration, setNarration] = useState(initial?.narration ?? '');
  const [reason, setReason] = useState(initialReason);
  const [partyId, setPartyId] = useState(initial?.partyId ?? '');
  const [placeOfSupply, setPlaceOfSupply] = useState(initial?.placeOfSupply ?? firmStateCode);
  const [invLines, setInvLines] = useState<InvLine[]>(
    initial?.invoiceLines?.length
      ? initial.invoiceLines.map((line, index) => ({
          key: 1000 + index,
          mode: line.itemId ? 'item' : 'amount',
          itemId: line.itemId ?? '',
          ledgerId: line.ledgerId ?? '',
          quantity: line.quantity ?? '',
          rate: line.rate ?? '',
          taxable: line.taxable ?? '',
          gstRate: line.gstRate ?? '18',
          cessRate: line.cessRate ?? '0',
        }))
      : [blankInvLine(), blankInvLine()],
  );
  const [accLines, setAccLines] = useState<AccLine[]>(
    initial?.ledgerLines?.length
      ? initial.ledgerLines.map((line, index) => ({
          key: 1000 + index,
          ledgerId: line.ledgerId,
          debit: line.debit,
          credit: line.credit,
        }))
      : [blankAccLine(), blankAccLine()],
  );

  const invoiceMode = GST_TYPES.includes(type);
  const partyGroup = type === 'purchase' || type === 'debit_note' ? 'creditor' : 'debtor';
  const partyOptions = ledgers.filter((l) => l.group === partyGroup);
  const amountLedgerGroups = type === 'purchase' || type === 'debit_note' ? ['purchase', 'expense'] : ['sales', 'income'];
  const amountLedgers = ledgers.filter((l) => amountLedgerGroups.includes(l.group));
  const accLedgers = ledgers; // accounting mode can hit any ledger, like Tally

  const intra = placeOfSupply === firmStateCode;
  const heads = taxHeads(intra, firmIsUtgst);
  const headALabel = heads.headA;
  const headBLabel = heads.headB ?? '';

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const ledgerById = useMemo(() => new Map(ledgers.map((l) => [l.id, l])), [ledgers]);

  // ---- live totals (preview only; server recomputes) ----
  const totals = useMemo(() => {
    const taxLines = invLines.map((line) => {
      const item = line.mode === 'item' && line.itemId ? itemById.get(Number(line.itemId)) : undefined;
      const taxable =
        line.mode === 'item'
          ? round2(toNumber(line.quantity) * toNumber(line.rate))
          : round2(toNumber(line.taxable));
      return {
        taxable,
        gstRate: toNumber(line.gstRate),
        cessRate: toNumber(line.cessRate),
        taxability: (item?.taxability as Taxability) ?? 'RATE',
      };
    }).filter((line) => line.taxable > 0);
    return computeVoucherTax(taxLines, intra, firmIsUtgst);
  }, [invLines, intra, firmIsUtgst, itemById]);

  const accTotals = useMemo(() => {
    const debit = round2(accLines.reduce((sum, l) => sum + toNumber(l.debit), 0));
    const credit = round2(accLines.reduce((sum, l) => sum + toNumber(l.credit), 0));
    return { debit, credit, diff: round2(debit - credit), balanced: debit > 0 && Math.abs(debit - credit) < 0.005 };
  }, [accLines]);

  const invoiceReady = Boolean(partyId) && totals.subtotal > 0;
  const reasonOk = !editing || reason.trim().length >= 5;
  const ready = (invoiceMode ? invoiceReady : accTotals.balanced) && reasonOk;

  function patchInv(key: number, patch: Partial<InvLine>) {
    setInvLines((lines) => lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }
  function onInvItem(line: InvLine, value: string) {
    if (value.startsWith('i:')) {
      const item = itemById.get(Number(value.slice(2)));
      patchInv(line.key, {
        mode: 'item',
        itemId: value.slice(2),
        ledgerId: '',
        gstRate: item ? String(item.gstRate) : line.gstRate,
        cessRate: item ? String(item.cessRate) : line.cessRate,
      });
    } else if (value.startsWith('l:')) {
      patchInv(line.key, { mode: 'amount', itemId: '', ledgerId: value.slice(2) });
    } else {
      patchInv(line.key, { mode: 'item', itemId: '', ledgerId: '' });
    }
  }
  function onAccLedger(line: AccLine, value: string) {
    patchAcc(line.key, { ledgerId: value });
  }
  function patchAcc(key: number, patch: Partial<AccLine>) {
    setAccLines((lines) => lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  const payload = JSON.stringify({
    type,
    date,
    refNumber: refNumber || undefined,
    narration: narration || undefined,
    partyLedgerId: invoiceMode ? Number(partyId) || undefined : undefined,
    placeOfSupplyCode: invoiceMode ? placeOfSupply : undefined,
    invoiceLines: invoiceMode
      ? invLines
          .map((line) => {
            const item = line.mode === 'item' && line.itemId ? itemById.get(Number(line.itemId)) : undefined;
            const ledger = line.mode === 'amount' && line.ledgerId ? ledgerById.get(Number(line.ledgerId)) : undefined;
            const taxable =
              line.mode === 'item'
                ? round2(toNumber(line.quantity) * toNumber(line.rate))
                : round2(toNumber(line.taxable));
            if (taxable <= 0) return null;
            return {
              itemId: item?.id ?? undefined,
              ledgerId: ledger?.id ?? undefined,
              ledgerName: ledger?.name ?? undefined,
              quantity: line.mode === 'item' && toNumber(line.quantity) > 0 ? toNumber(line.quantity) : undefined,
              rate: line.mode === 'item' && toNumber(line.rate) > 0 ? toNumber(line.rate) : undefined,
              taxable: line.mode === 'amount' ? taxable : undefined,
              gstRate: toNumber(line.gstRate),
              cessRate: toNumber(line.cessRate),
              taxability: item?.taxability ?? undefined,
            };
          })
          .filter(Boolean)
      : undefined,
    ledgerLines: !invoiceMode
      ? accLines
          .map((line) => ({
            ledgerId: Number(line.ledgerId),
            debit: toNumber(line.debit),
            credit: toNumber(line.credit),
          }))
          .filter((line) => line.ledgerId > 0 && (line.debit > 0 || line.credit > 0))
      : undefined,
  });

  return (
    <form
      action={editing ? reviseVoucherAction : createVoucherAction}
      className="stack"
      style={{ maxWidth: 'none' }}
    >
      <input type="hidden" name="code" value={code} />
      {editing && voucherId ? <input type="hidden" name="voucherId" value={voucherId} /> : null}
      <input type="hidden" name="payload" value={payload} />

      <div className="card">
        <div className="row-grid" style={{ maxWidth: 'none' }}>
          <label>
            Voucher type
            <select
              value={type}
              onChange={(e) => setType(e.target.value as VoucherType)}
              disabled={editing}
              title={editing ? 'Voucher type is fixed once posted' : undefined}
            >
              {POSTING_TYPES.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label} ({t.shortcut})
                </option>
              ))}
            </select>
            {editing ? (
              <span className="small muted">Type and number are locked; edit the lines, not the type.</span>
            ) : null}
          </label>
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label>
            Reference no
            <input value={refNumber} onChange={(e) => setRefNumber(e.target.value)} placeholder="e.g. invoice ref" />
          </label>
        </div>
      </div>

      {invoiceMode ? (
        <>
          <div className="card">
            <div className="row-grid" style={{ maxWidth: 'none' }}>
              <label>
                Party ({partyGroup === 'debtor' ? 'sundry debtor' : 'sundry creditor'})
                <select value={partyId} onChange={(e) => setPartyId(e.target.value)} required>
                  <option value="">— select party —</option>
                  {partyOptions.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                {partyOptions.length === 0 ? (
                  <span className="small" style={{ color: 'var(--danger)' }}>
                    No {partyGroup} ledger yet — create one under Masters.
                  </span>
                ) : null}
              </label>
              <label>
                Place of supply
                <select value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)}>
                  {INDIAN_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="small muted" style={{ alignSelf: 'end', paddingBottom: 6 }}>
                {intra ? `${headALabel} + ${headBLabel} (intra-state)` : 'IGST (inter-state)'}
              </div>
            </div>
          </div>

          <div className="card voucher-lines">
            <table>
              <thead>
                <tr>
                  <th style={{ width: '34%' }}>Item / ledger</th>
                  <th style={{ width: '9%' }}>Qty</th>
                  <th style={{ width: '11%' }}>Rate</th>
                  <th style={{ width: '13%' }}>Amount</th>
                  <th style={{ width: '11%' }}>GST %</th>
                  <th style={{ width: '9%' }}>Cess %</th>
                  <th style={{ width: '8%' }}>Taxable</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {invLines.map((line) => {
                  const taxable =
                    line.mode === 'item'
                      ? round2(toNumber(line.quantity) * toNumber(line.rate))
                      : round2(toNumber(line.taxable));
                  return (
                    <tr key={line.key}>
                      <td>
                        <select
                          value={line.mode === 'item' && line.itemId ? `i:${line.itemId}` : line.mode === 'amount' && line.ledgerId ? `l:${line.ledgerId}` : ''}
                          onChange={(e) => onInvItem(line, e.target.value)}
                        >
                          <option value="">— select —</option>
                          <optgroup label="Stock items">
                            {items.map((item) => (
                              <option key={item.id} value={`i:${item.id}`}>
                                {item.name} {item.unitName ? `(${item.unitName})` : ''}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Plain ledger line (services / non-stock)">
                            {amountLedgers.map((l) => (
                              <option key={l.id} value={`l:${l.id}`}>
                                {l.name}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={line.quantity}
                          onChange={(e) => patchInv(line.key, { quantity: e.target.value })}
                          disabled={line.mode === 'amount'}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={line.rate}
                          onChange={(e) => patchInv(line.key, { rate: e.target.value })}
                          disabled={line.mode === 'amount'}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={line.mode === 'amount' ? line.taxable : taxable > 0 ? taxable : ''}
                          onChange={(e) => patchInv(line.key, { taxable: e.target.value })}
                          disabled={line.mode === 'item'}
                          placeholder={line.mode === 'amount' ? 'amount' : ''}
                        />
                      </td>
                      <td>
                        <select value={line.gstRate} onChange={(e) => patchInv(line.key, { gstRate: e.target.value })}>
                          {rates.map((rate) => (
                            <option key={rate} value={rate}>
                              {rate}%
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={line.cessRate}
                          onChange={(e) => patchInv(line.key, { cessRate: e.target.value })}
                        />
                      </td>
                      <td className="num">{taxable > 0 ? formatAmount(taxable) : '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => setInvLines((lines) => (lines.length > 1 ? lines.filter((l) => l.key !== line.key) : lines))}
                          aria-label="Remove line"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div style={{ marginTop: 8 }}>
              <button type="button" onClick={() => setInvLines((lines) => [...lines, blankInvLine()])}>
                + Add line
              </button>
            </div>
          </div>

          <div className="total-strip">
            <span>
              Taxable <strong>{formatAmount(totals.subtotal)}</strong>
            </span>
            <span>
              {headALabel} <strong>{formatAmount(totals.cgst)}</strong>
            </span>
            {heads.headB ? (
              <span>
                {headBLabel} <strong>{formatAmount(totals.sgst)}</strong>
              </span>
            ) : null}
            {!intra ? (
              <span>
                IGST <strong>{formatAmount(totals.igst)}</strong>
              </span>
            ) : null}
            {totals.cess > 0 ? (
              <span>
                Cess <strong>{formatAmount(totals.cess)}</strong>
              </span>
            ) : null}
            {totals.roundOff !== 0 ? (
              <span>
                Round off <strong>{formatAmount(totals.roundOff)}</strong>
              </span>
            ) : null}
            <span className="grand">Total ₹{formatAmount(totals.total)}</span>
          </div>
        </>
      ) : (
        <>
          <div className="card voucher-lines">
            <table>
              <thead>
                <tr>
                  <th style={{ width: '50%' }}>Ledger</th>
                  <th style={{ width: '20%' }}>Debit (₹)</th>
                  <th style={{ width: '20%' }}>Credit (₹)</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {accLines.map((line) => (
                  <tr key={line.key}>
                    <td>
                      <select value={line.ledgerId} onChange={(e) => onAccLedger(line, e.target.value)}>
                        <option value="">— select ledger —</option>
                        {accLedgers.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name} ({l.group})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.debit}
                        onChange={(e) => patchAcc(line.key, { debit: e.target.value, credit: '' })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.credit}
                        onChange={(e) => patchAcc(line.key, { credit: e.target.value, debit: '' })}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => setAccLines((lines) => (lines.length > 1 ? lines.filter((l) => l.key !== line.key) : lines))}
                        aria-label="Remove line"
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ marginTop: 8 }}>
              <button type="button" onClick={() => setAccLines((lines) => [...lines, blankAccLine()])}>
                + Add line
              </button>
            </div>
          </div>

          <div className="total-strip">
            <span>
              Debit <strong>{formatAmount(accTotals.debit)}</strong>
            </span>
            <span>
              Credit <strong>{formatAmount(accTotals.credit)}</strong>
            </span>
            <span className={accTotals.balanced ? '' : 'small'} style={{ color: accTotals.balanced ? 'var(--ok)' : 'var(--danger)' }}>
              {accTotals.balanced ? '✓ Balanced' : `Difference ${formatAmount(Math.abs(accTotals.diff))}`}
            </span>
            <span className="grand">Total ₹{formatAmount(accTotals.debit)}</span>
          </div>
        </>
      )}

      <div className="card">
        <label>
          Narration
          <textarea rows={2} value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Optional note stored on the voucher" />
        </label>
      </div>

      {editing ? (
        <div className="card">
          <label>
            Reason for the change <span style={{ color: 'var(--danger)' }}>*</span>
            <input
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. customer returned 2 qty — reduced line 1"
              required
              minLength={5}
            />
          </label>
          <p className="small muted" style={{ marginTop: 6 }}>
            Mandatory (§17.4). The reason, the before/after figures and your name go into the hash-chained
            audit trail, and the voucher version increases by one.
          </p>
        </div>
      ) : null}

      <div className="actions" style={{ display: 'flex', gap: 8 }}>
        <button type="submit" className="primary" disabled={!ready}>
          {editing ? 'Save changes & re-post' : 'Save voucher'}
        </button>
        {!ready ? (
          <span className="small muted" style={{ alignSelf: 'center' }}>
            {!reasonOk
              ? 'Give the reason for the change first.'
              : invoiceMode
                ? 'Pick a party and add at least one line with an amount.'
                : 'Enter debit and credit lines that balance.'}
          </span>
        ) : null}
      </div>
    </form>
  );
}
