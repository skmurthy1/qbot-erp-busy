import {
  Check,
  Copy,
  FileText,
  Link2,
  LoaderCircle,
  Mail,
  MessageCircle,
  Paperclip,
  Plus,
  Printer,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { CreatableSelect } from '@/components/ui/CreatableSelect';
import { Dialog } from '@/components/ui/Dialog';
import { VoucherPrintDialog } from './VoucherPrintDialog';
import { DocumentIntakePanel } from './DocumentIntakePanel';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { MasterCombobox } from '@/components/ui/MasterCombobox';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type {
  ErpOrder,
  LedgerAccount,
  LedgerGroup,
  StockItem,
  SupplyType,
  Voucher,
  VoucherAttachment,
  VoucherDefaultAllocation,
  VoucherLine,
  VoucherType,
  ChequePayableAt,
} from '@/types/erp';
import { cn } from '@/lib/cn';
import { addDays, nowISO } from '@/lib/date';
import { flushCloudWithin } from '@/lib/cloudFlush';
import {
  PENDING_VOUCHER_ALTER_KEY,
  PENDING_VOUCHER_KEY,
  LEDGER_GROUPS,
  LEDGER_GROUP_LABEL,
  VOUCHER_ALTER_EVENT,
  VOUCHER_META,
  VOUCHER_ORDER,
  VOUCHER_TYPE_EVENT,
} from '@/lib/constants';
import {
  buildBills,
  creditExposure,
  planAllocation,
  type AllocationMethod,
  type BillRow,
} from '@/lib/bills';
import { cleanRate, rateOn, termsFor } from '@/lib/fx';
import { PAYABLE_AT } from '@/lib/pdc';
import {
  computeVoucherTotals,
  nextOrderNumber,
  nextVoucherNumber,
  voucherToLedgerEntries,
} from '@/lib/gst';
import { uid } from '@/lib/id';
import { stockSummary } from '@/lib/inventory';
import { formatINRDecimal, round2, toNumber } from '@/lib/money';
import { documentMessage, mailtoLink } from '@/lib/delivery';
import { deliverInvoiceOnWhatsApp } from '@/lib/invoicePdf';
import { isStaleBuildError } from '@/lib/staleBuild';
import {
  intakeAttachment,
  intakeFileUrl,
  uploadIntakeFile,
  type IntakeFile,
  type IntakeResult,
} from '@/lib/intake';
import { partyPhone } from '@/lib/whatsapp';
import { gstCategoryOf, itemRateFor, requestItemMaster } from '@/lib/itemMaster';
import {
  serviceSuggestionsFromVouchers,
  type ServiceSuggestion,
} from '@/lib/serviceSuggestions';
import { requestAccountMaster } from '@/lib/accountMaster';
import {
  stageMasterHandoff,
  takeMasterHandoff,
  type MasterHandoff,
} from '@/lib/masterHandoff';
import { ledgerGroupChoices, masterListsOf, customGroup } from '@/lib/masterLists';
import { navigate } from '@/lib/route';
import { panFromGstin, quarterOf, TDS_SECTIONS } from '@/lib/tds';
import { setVoucherUnsaved } from '@/lib/unsavedVoucher';
import { INDIAN_STATES, stateCodeFromGstin, stateName } from '@/lib/states';
import { isValidGstin } from '@/lib/validation';
// P-071 — the class a desk is keyed under: which types it may raise and the heads it locks.
import { classLineFor, classesFor } from '@/lib/voucherClasses';
import {
  filterByAttributes,
  isKnownUqc,
  unitNameOptions,
  usedAttributeValues,
  uqcFor,
} from '@/lib/units';
import {
  ENTRY_MODES,
  alterationCount,
  duplicateNumber,
  editConflict,
  evaluateGates,
  narrationLibrary,
  nextFreeNumber,
  sameInvoiceMatches,
  UndoStack,
  type DraftEntryMode,
  type DraftLike,
} from '@/lib/voucherLifecycle';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

const GST_RATES = [0, 5, 12, 18, 28];

/** Types a read document cannot reconstruct row by row — the file is only attached. */
const MANUAL_INTAKE_TYPES = new Set<VoucherType>([
  'stock_journal',
  'physical_stock',
  'payroll',
  'attendance',
  'memorandum',
]);

/** Types whose postings come from an amount plus named heads, not from the item grid. */
const MONEY_INTAKE_TYPES = new Set<VoucherType>([
  'receipt',
  'payment',
  'contra',
  'journal',
  'expense_report',
]);

interface QuickStockDraft {
  lineId: string;
  side: 'production' | 'consumption';
  name: string;
  sku: string;
  description: string;
  gstCategory: 'HSN' | 'SAC';
  hsn: string;
  unit: string;
  gstRate: string;
  rate: string;
}

interface LineDraft {
  id: string;
  stockItemId: string;
  ledgerName: string;
  /** The description printed under the item name; distinct from the line note. */
  description: string;
  hsn: string;
  qty: string;
  rate: string;
  gstRate: number;
  godown: string;
  batchNumber: string;
  expDate: string;
  serialsText: string;
  /** UI-334 / P-068 — a note carried by the line, not the voucher. */
  note: string;
}

/**
 * Everything typed on a voucher, kept while the operator steps into a full master so the
 * return trip lands on the same half-typed bill instead of a blank entry screen.
 */
interface VoucherResume {
  type: VoucherType;
  voucherClassId: string;
  projectId: string;
  date: string;
  partyName: string;
  partyGstin: string;
  partyAddress: string;
  placeOfSupply: string;
  supplyOverride: SupplyType | '';
  rcm: boolean;
  lut: boolean;
  narration: string;
  paymentMode: 'bank' | 'cash';
  amount: string;
  fromAccount: string;
  toAccount: string;
  debitAccount: string;
  creditAccount: string;
  consumptionLines: LineDraft[];
  chequeNo: string;
  chequeDate: string;
  chequePayableAt: ChequePayableAt;
  effectiveDate: string;
  reversesOn: string;
  optionalEntry: boolean;
  lines: LineDraft[];
  roundTotal: boolean;
  currencyCode: string;
  fxRateInput: string;
  fxAmountInput: string;
  entryMode: DraftEntryMode;
  alterTargetId: string;
  alterReason: string;
  manualNumber: string;
  attachments: VoucherAttachment[];
  tdsSection: string;
  tdsNotApplicable: boolean;
  ewayBillNo: string;
  allocationPicks: Record<string, number>;
}

const VOUCHER_RESUME_KEY = 'nexora.voucher.resume';

function saveVoucherResume(resume: VoucherResume): void {
  try {
    window.sessionStorage.setItem(VOUCHER_RESUME_KEY, JSON.stringify(resume));
  } catch {
    // Storage disabled: the master still opens, only the typed voucher is lost.
  }
}

function takeVoucherResume(): VoucherResume | null {
  try {
    const stored = window.sessionStorage.getItem(VOUCHER_RESUME_KEY);
    if (!stored) return null;
    window.sessionStorage.removeItem(VOUCHER_RESUME_KEY);
    const parsed = JSON.parse(stored) as Partial<VoucherResume>;
    if (!parsed.type || !(VOUCHER_ORDER as string[]).includes(parsed.type)) return null;
    return parsed as VoucherResume;
  } catch {
    return null;
  }
}

/** UI-340 / P-067 — the allocation methods the bill-allocation overlay offers. */
const ALLOCATION_METHODS: { id: AllocationMethod; label: string; means: string }[] = [
  { id: 'fifo', label: 'FIFO', means: 'oldest open bill first' },
  { id: 'lifo', label: 'LIFO', means: 'newest open bill first' },
  { id: 'by-due-date', label: 'By due date', means: 'most overdue first' },
  { id: 'specific', label: 'Specific', means: 'the bill you name' },
  { id: 'manual', label: 'Manual', means: 'you type each amount' },
];

const MODE_ALIASES: Record<string, DraftEntryMode> = {
  accounting: 'details',
  inventory: 'item_invoice',
  details: 'details',
  item_invoice: 'item_invoice',
  inventory_only: 'inventory_only',
};

/**
 * F12 default entry mode mapped onto the three §18.2 modes. Only an
 * inventory-bearing voucher type gets a say — the rest always open on details.
 */
function modeForType(inventoryType: boolean, configMode: string): DraftEntryMode {
  if (!inventoryType) return 'details';
  return MODE_ALIASES[configMode] ?? 'item_invoice';
}

/** Voucher types that draw stock down, so they can go negative (§18.6 line 1919). */
const OUTBOUND_TYPES: VoucherType[] = ['sales', 'delivery_challan', 'rejection_out'];

/** The sections a regular purchase bill attracts — the TDS chip at entry (ch 30). */
const PURCHASE_SECTIONS = ['194C', '194J', '194I', '194H', '194R'];

/** §18.6 line 1913-1925 — the warning rows the app may raise, and where each fix lives. */
const GATE_ROUTES: Record<string, string> = {
  period_locked: '#/erp/daybook',
  filed_period: '#/erp/gst',
  credit_limit: '#/erp/ledgers',
  place_of_supply: '#/erp/masters',
  rcm_ledger: '#/erp/masters',
};

/** Warnings the operator may wave through once per session; errors never. */
const ACKABLE_GATES = new Set(['duplicate_invoice', 'negative_stock', 'credit_limit']);

/** §18.6 line 1924: a single chargeable bill at or above this needs a section. */
const TDS_ENTRY_THRESHOLD = 30000;

function sectionRate(key: string): number {
  const section = TDS_SECTIONS.find((entry) => entry.key === key);
  return section?.rate ?? section?.rateOther ?? 0;
}

function sectionSubject(key: string): string {
  return TDS_SECTIONS.find((entry) => entry.key === key)?.subject ?? key;
}

/**
 * P-072 — the Dr/Cr entry a company keeps for a voucher type, the table BUSY holds under
 * Default Accounting Entries in F12. The screen opens on it and the operator overrides on
 * the voucher, so a default never posts anything by itself. `null` means nothing is
 * configured, and the screen keeps the opening it has always used.
 */
function presetEntry(defaults: VoucherDefaultAllocation[], type: VoucherType) {
  return defaults.find((entry) => entry.voucherType === type) ?? null;
}

function makeLine(gstRate = 18): LineDraft {
  return {
    id: uid('line'),
    stockItemId: '',
    ledgerName: '',
    description: '',
    hsn: '',
    qty: '1',
    rate: '',
    gstRate,
    godown: '',
    batchNumber: '',
    expDate: '',
    serialsText: '',
    note: '',
  };
}

function pendingVoucherType(): VoucherType | null {
  if (typeof window === 'undefined') return null;
  const stored = window.sessionStorage.getItem(PENDING_VOUCHER_KEY);
  return stored && (VOUCHER_ORDER as string[]).includes(stored) ? (stored as VoucherType) : null;
}

function initialVoucherType(): VoucherType {
  // Non-destructive: the entry-mode default reads it too, and the mount effect clears it.
  return pendingVoucherType() ?? 'sales';
}

/** Prefix that tells a picker row for a previously billed service apart from a stock item id. */
const SERVICE_OPTION_PREFIX = 'svc:';

function VoucherLineRow({
  line,
  index,
  stockItems,
  pickItems,
  services = [],
  godowns,
  onPatch,
  onRemove,
  onQuickCreate,
  onCreateGodown,
  showGst,
  showHsn,
  canRemove,
  hideRate = false,
  bookInfo = null,
  priceKind = 'sales',
  gstAttention = false,
}: {
  line: LineDraft;
  index: number;
  stockItems: StockItem[];
  /** P-166 — the attribute pick list: what the dropdown offers, which can be narrower. */
  pickItems?: StockItem[];
  /** Services already billed as free-text lines, offered beside the stock items. */
  services?: ServiceSuggestion[];
  godowns: string[];
  onPatch: (id: string, patch: Partial<LineDraft>) => void;
  onRemove: () => void;
  onQuickCreate: () => void;
  onCreateGodown: (name: string) => void;
  showGst: boolean;
  showHsn: boolean;
  canRemove: boolean;
  hideRate?: boolean;
  bookInfo?: { bookQty: number; avgRate: number } | null;
  priceKind?: 'sales' | 'purchase';
  gstAttention?: boolean;
}) {
  const item = stockItems.find((entry) => entry.id === line.stockItemId);
  // The filter narrows what is offered, never what is already on the bill: a line carrying an
  // item the current attribute choice excludes still shows it, or the operator would be told
  // the line has no item at all.
  const options = pickItems ?? stockItems;
  const optionList = item && !options.includes(item) ? [...options, item] : options;
  // A service line carries no stock item, so the field prints the ledger name it was saved with.
  const shown = item?.name ?? line.ledgerName;
  const lineAmount = round2(toNumber(line.qty) * toNumber(line.rate));
  const counted = toNumber(line.qty);
  const difference = bookInfo ? round2(counted - bookInfo.bookQty) : null;
  return (
    <div className="px-4 py-3">
      <div className="grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-5">
          <label
            htmlFor={`${line.id}-item`}
            className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
          >
            Item {index + 1}
          </label>
          <MasterCombobox
            id={`${line.id}-item`}
            ariaLabel={`Item ${index + 1}`}
            value={shown}
            options={[
              { value: '', label: 'Service / ledger line' },
              ...optionList.map((entry) => ({
                value: entry.id,
                label: `${entry.name} (${entry.sku}) · ${gstCategoryOf(entry)} ${entry.hsn}`,
                keywords: `${entry.name} ${entry.sku} ${entry.alias ?? ''} ${(entry.aliases ?? []).join(' ')} ${entry.hsn}`,
              })),
              ...services.map((entry) => ({
                value: `${SERVICE_OPTION_PREFIX}${entry.name}`,
                label: `${entry.name} · service${entry.hsn ? ` · HSN ${entry.hsn}` : ''}`,
                keywords: [entry.description, entry.hsn ? `HSN ${entry.hsn}` : '']
                  .filter(Boolean)
                  .join(' · '),
              })),
            ]}
            placeholder="Search item or service"
            className="mt-1 text-sm"
            onChange={() => {
              // Typing filters the list; the line only changes when a row is taken.
            }}
            onSelect={(option) => {
              if (!option.value) {
                onPatch(line.id, {
                  stockItemId: '',
                  ledgerName: '',
                  hsn: '',
                  gstRate: line.gstRate,
                });
                return;
              }
              if (option.value.startsWith(SERVICE_OPTION_PREFIX)) {
                const name = option.value.slice(SERVICE_OPTION_PREFIX.length);
                const service = services.find((entry) => entry.name === name);
                onPatch(line.id, {
                  stockItemId: '',
                  ledgerName: name,
                  description: service?.description || line.description,
                  hsn: service?.hsn ?? line.hsn,
                  rate: service?.rate ? String(service.rate) : line.rate,
                  gstRate: service?.gstRate ?? line.gstRate,
                });
                return;
              }
              const next = stockItems.find((entry) => entry.id === option.value);
              onPatch(line.id, {
                stockItemId: option.value,
                ledgerName: next?.name ?? '',
                description: next ? next.description ?? '' : line.description,
                hsn: next?.hsn ?? '',
                rate: next ? String(itemRateFor(next, priceKind)) : line.rate,
                gstRate: next ? next.gstRate : line.gstRate,
              });
            }}
            createLabel="+ Create new stock item…"
            onCreateSelect={onQuickCreate}
          />
          {stockItems.length === 0 ? (
            <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
              {services.length
                ? 'No stock items yet — services billed before are listed above'
                : 'No stock items yet — choose “Create new stock item”'}
            </p>
          ) : optionList.length < stockItems.length ? (
            <p className="mt-1 text-[10px] text-muted-foreground">
              {optionList.length} of {stockItems.length} items match the attribute pick
            </p>
          ) : null}
        </div>
        <div className="sm:col-span-2">
          <label
            htmlFor={`${line.id}-qty`}
            className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
          >
            {hideRate ? 'Counted qty' : 'Qty'}
          </label>
          <Input
            id={`${line.id}-qty`}
            inputMode="decimal"
            value={line.qty}
            onChange={(event) =>
              onPatch(line.id, {
                qty: event.target.value.replace(/[^\d.]/g, ''),
              })
            }
            className="mt-1 font-mono text-sm tabular-nums"
          />
        </div>
        {!hideRate ? (
          <div className="sm:col-span-2">
            <label
              htmlFor={`${line.id}-rate`}
              className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
            >
              Rate ₹
            </label>
            <Input
              id={`${line.id}-rate`}
              inputMode="decimal"
              value={line.rate}
              onChange={(event) =>
                onPatch(line.id, {
                  rate: event.target.value.replace(/[^\d.]/g, ''),
                })
              }
              placeholder="0.00"
              className="mt-1 font-mono text-sm tabular-nums"
            />
          </div>
        ) : null}
        {godowns.length > 1 ? (
          <div className="sm:col-span-2">
            <label
              htmlFor={`${line.id}-godown`}
              className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
            >
              Godown
            </label>
            <CreatableSelect
              id={`${line.id}-godown`}
              value={line.godown || item?.godown || godowns[0]}
              onChange={(godown) => onPatch(line.id, { godown })}
              options={godowns.map((name) => ({ value: name, label: name }))}
              className="mt-1 h-10 text-xs"
              createLabel="+ Create new godown…"
              create={{
                title: 'Create godown',
                nameLabel: 'Godown name',
                namePlaceholder: 'Warehouse 2',
                existingNames: godowns,
                onCreate: ({ name }) => {
                  onCreateGodown(name);
                  return { value: name };
                },
              }}
            />
          </div>
        ) : null}
        {item?.batchTracking ? (
          <>
            <div className="sm:col-span-2">
              <label
                htmlFor={`${line.id}-batch`}
                className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
              >
                Batch no.
              </label>
              <Input
                id={`${line.id}-batch`}
                value={line.batchNumber}
                onChange={(event) => onPatch(line.id, { batchNumber: event.target.value })}
                placeholder="B-2026-01"
                className="mt-1 font-mono text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label
                htmlFor={`${line.id}-exp`}
                className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
              >
                Expiry
              </label>
              <Input
                id={`${line.id}-exp`}
                type="date"
                value={line.expDate}
                onChange={(event) => onPatch(line.id, { expDate: event.target.value })}
                className="mt-1 font-mono text-xs"
              />
            </div>
          </>
        ) : null}
        {item?.serialTracking ? (
          <div className="sm:col-span-4">
            <label
              htmlFor={`${line.id}-serials`}
              className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
            >
              Serial numbers (comma-separated)
            </label>
            <Input
              id={`${line.id}-serials`}
              value={line.serialsText}
              onChange={(event) => onPatch(line.id, { serialsText: event.target.value })}
              placeholder="SN001, SN002, SN003"
              className="mt-1 font-mono text-xs"
            />
          </div>
        ) : null}
        {showGst ? (
          <div className="sm:col-span-2">
            <label
              htmlFor={`${line.id}-gst`}
              className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
            >
              GST
            </label>
            <Select
              id={`${line.id}-gst`}
              value={String(line.gstRate)}
              onChange={(event) => onPatch(line.id, { gstRate: Number(event.target.value) })}
              className={cn(
                'mt-1 h-10 font-mono text-xs',
                gstAttention &&
                  'ring-2 ring-brand-amber ring-offset-1 ring-offset-card',
              )}
            >
              {GST_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}%
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div className={cn('flex items-end', showGst ? 'sm:col-span-1' : 'sm:col-span-3')}>
          <button
            type="button"
            aria-label={`Remove line ${index + 1}`}
            title="Remove line"
            disabled={!canRemove}
            onClick={onRemove}
            className="mb-0.5 rounded-sm p-2 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red disabled:pointer-events-none disabled:opacity-30"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>
      <div className="mt-2">
        <label
          htmlFor={`${line.id}-description`}
          className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
        >
          Item description (optional)
        </label>
        <textarea
          id={`${line.id}-description`}
          rows={2}
          value={line.description}
          onChange={(event) => onPatch(line.id, { description: event.target.value })}
          placeholder="Optional — what is being sold, printed under the item name"
          className="mt-1 w-full rounded-sm border border-border bg-card px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
        <div className="flex min-w-[14rem] flex-1 flex-wrap items-end gap-3">
          {item && bookInfo ? (
            <>
              <p className="pb-2 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                {item.unit} · book {bookInfo.bookQty} @ {formatINRDecimal(bookInfo.avgRate)}
              </p>
              {difference !== null && difference !== 0 ? (
                <span
                  className={cn(
                    'mb-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em]',
                    difference > 0
                      ? 'bg-brand-green/10 text-brand-green'
                      : 'bg-brand-red/10 text-brand-red',
                  )}
                >
                  {difference > 0 ? `Surplus ${difference}` : `Shortage ${Math.abs(difference)}`}
                </span>
              ) : counted > 0 ? (
                <span className="mb-1.5 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                  Matches book
                </span>
              ) : null}
            </>
          ) : item ? (
            <p className="pb-2 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
              {item.unit} · {line.godown || item.godown}
            </p>
          ) : (
            <div className="min-w-[12rem] flex-1">
              <label
                htmlFor={`${line.id}-ledger`}
                className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
              >
                Service or ledger name
              </label>
              <Input
                id={`${line.id}-ledger`}
                list="voucher-ledgers"
                value={line.ledgerName}
                onChange={(event) => onPatch(line.id, { ledgerName: event.target.value })}
                placeholder="Consulting services"
                className="mt-1 h-8 text-xs"
              />
            </div>
          )}
          {showHsn ? (
            <div className="w-28">
              <label
                htmlFor={`${line.id}-hsn`}
                className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
              >
                HSN / SAC
              </label>
              <Input
                id={`${line.id}-hsn`}
                inputMode="numeric"
                value={line.hsn}
                onChange={(event) =>
                  onPatch(line.id, {
                    hsn: event.target.value.replace(/[^\d]/g, '').slice(0, 8),
                  })
                }
                placeholder="6205 / 9983"
                className="mt-1 h-8 font-mono text-xs"
              />
            </div>
          ) : null}
          <div className="min-w-[10rem] flex-1">
            <label
              htmlFor={`${line.id}-note`}
              className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
            >
              Line note
            </label>
            <Input
              id={`${line.id}-note`}
              value={line.note}
              onChange={(event) => onPatch(line.id, { note: event.target.value })}
              placeholder="As per PO-118"
              className="mt-1 h-8 text-xs"
            />
          </div>
        </div>
        <p className="font-mono text-xs tabular-nums text-muted-foreground">
          {bookInfo
            ? `Value ${formatINRDecimal(round2(counted * bookInfo.avgRate))}`
            : `Taxable ${formatINRDecimal(lineAmount)}`}
        </p>
      </div>
    </div>
  );
}

export function VoucherEntry({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  // P-025 — the unit a quick item is created in comes from the company's unit master, so a firm
  // that bills in "Carton" can create the item in Carton instead of being handed seven words.
  const unitNames = useMemo(() => unitNameOptions(dataset.units), [dataset.units]);
  const masterLists = useMemo(() => masterListsOf(dataset), [dataset.masterLists]);
  const accountGroupOptions = useMemo(
    () =>
      ledgerGroupChoices(
        masterLists,
        LEDGER_GROUPS.map((group) => ({
          value: group,
          label: LEDGER_GROUP_LABEL[group],
        })),
      ),
    [masterLists],
  );
  // P-166 — brand / size / colour narrow the item pick list while a bill is being typed, which
  // is what an operator with four thousand SKUs actually wants at 8 pm.
  const [attributeFilter, setAttributeFilter] = useState<Record<string, string>>({});
  const pickItems = useMemo(
    () => filterByAttributes(dataset.stockItems, dataset.attributes, attributeFilter),
    [dataset.stockItems, dataset.attributes, attributeFilter],
  );
  // Services billed on earlier invoices live only on those voucher lines, so the picker reads
  // them back from the saved vouchers instead of claiming the firm has none.
  const serviceSuggestions = useMemo(
    () => serviceSuggestionsFromVouchers(dataset.vouchers, dataset.stockItems),
    [dataset.vouchers, dataset.stockItems],
  );
  const attributeFilterOn = dataset.attributes.some(
    (dimension) => (attributeFilter[dimension.name] ?? '').trim(),
  );
  // P-210 — the operator on this session decides what may be saved at all.
  const { operator: workingAs, can } = useOperator();

  const [type, setType] = useState<VoucherType>(initialVoucherType);
  // P-071 — the class this entry is being keyed under, if the desk is restricted.
  const [voucherClassId, setVoucherClassId] = useState('');
  // P-036 — the job this entry is booked against, so its revenue and cost land on the project.
  const [projectId, setProjectId] = useState('');
  const [date, setDate] = useState(today);
  const [roundTotal, setRoundTotal] = useState(true);
  const [partyName, setPartyName] = useState('');
  const [partyGstin, setPartyGstin] = useState('');
  // Read from the uploaded bill; printed under "Billed to" without touching the ledger master.
  const [partyAddress, setPartyAddress] = useState('');
  const [placeOfSupply, setPlaceOfSupply] = useState(client.stateCode);
  const [supplyOverride, setSupplyOverride] = useState<SupplyType | ''>('');
  const [rcm, setRcm] = useState(false);
  const [lut, setLut] = useState(false);
  const [narration, setNarration] = useState(dataset.config.defaultNarration);
  const [paymentMode, setPaymentMode] = useState<'bank' | 'cash'>('bank');
  const [amount, setAmount] = useState('');
  const [fromAccount, setFromAccount] = useState(() => presetEntry(dataset.defaults, type)?.creditLedger ?? 'Cash');
  const [toAccount, setToAccount] = useState(() => presetEntry(dataset.defaults, type)?.debitLedger ?? 'Bank');
  const [debitAccount, setDebitAccount] = useState(() => presetEntry(dataset.defaults, type)?.debitLedger ?? 'Office rent');
  const [creditAccount, setCreditAccount] = useState(() => presetEntry(dataset.defaults, type)?.creditLedger ?? 'Cash');
  const [consumptionLines, setConsumptionLines] = useState<LineDraft[]>(() => [makeLine()]);
  const [chequeNo, setChequeNo] = useState('');
  const [chequeDate, setChequeDate] = useState('');
  // P-179 — the legal character of the instrument. The register owns the clearing
  // state; the entry screen only records how the cheque is payable at par.
  const [chequePayableAt, setChequePayableAt] = useState<ChequePayableAt>('at-par');
  // P-063 — the day the entry takes effect. Blank means the voucher date itself,
  // which is how every entry behaved before the field existed.
  const [effectiveDate, setEffectiveDate] = useState('');
  // P-062 — a soft negative: the day this entry is expected to unwind itself. The
  // mirror journal is raised from the day book, never by editing this voucher.
  const [reversesOn, setReversesOn] = useState('');
  // P-061 — an optional voucher keeps its number and its place in the day book but
  // never reaches a ledger, a party balance, a stock figure or a GST return.
  const [optionalEntry, setOptionalEntry] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>(() => [makeLine()]);
  const [partyError, setPartyError] = useState('');
  const [gstinError, setGstinError] = useState('');
  const [formError, setFormError] = useState('');
  const [posted, setPosted] = useState<Voucher | null>(null);
  const [saving, setSaving] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);
  const savingRef = useRef(false);
  const [printTarget, setPrintTarget] = useState<Voucher | null>(null);
  const [quickStock, setQuickStock] = useState<QuickStockDraft | null>(null);
  const [quickStockError, setQuickStockError] = useState('');

  // P-188 — the original currency terms. The line grid stays in rupees; these three
  // only decide what the voucher *was raised in*, which is what the realisation and
  // revaluation reports later read off `voucher.currency`.
  // P-007 — the books may be kept in a currency other than the rupee; the voucher still stores
  // its lines in the base, and this is the code that counts as "home" on this screen.
  const baseCurrency = dataset.config.baseCurrency || 'INR';
  const [currencyCode, setCurrencyCode] = useState(baseCurrency);
  const [fxRateInput, setFxRateInput] = useState('');
  const [fxAmountInput, setFxAmountInput] = useState('');

  // Wave D — lifecycle, entry mode, attachments and bill allocation (UI-330/334/340/345/353).
  const [entryMode, setEntryMode] = useState<DraftEntryMode>(() =>
    modeForType(VOUCHER_META[initialVoucherType()].inventory, dataset.config.entryMode),
  );
  const [alterTarget, setAlterTarget] = useState<Voucher | null>(null);
  /**
   * P-105 / UI-353 — the reason a saved entry is being reopened. It travels with the alter
   * dispatch, lands on the voucher and in its history line, and is what the conduct summary
   * checks before calling a change unexplained.
   */
  const [alterReason, setAlterReason] = useState('');
  /** F12 numbering — the typed number when the company enters vouchers manually. */
  const [manualNumber, setManualNumber] = useState('');
  const [attachments, setAttachments] = useState<VoucherAttachment[]>([]);
  /** What the last read document put into this form, so the operator knows to check it. */
  const [intakeNote, setIntakeNote] = useState<null | {
    title: string;
    detail: string;
    warnings: string[];
  }>(null);
  const [ackedGates, setAckedGates] = useState<string[]>([]);
  const [allocationMethod, setAllocationMethod] = useState<AllocationMethod>('fifo');
  const [allocationPicks, setAllocationPicks] = useState<Record<string, number>>({});
  const [allocationOpen, setAllocationOpen] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const [tdsSection, setTdsSection] = useState('');
  const [tdsNotApplicable, setTdsNotApplicable] = useState(false);
  /** The supplier's own e-way number; typed here or read off the uploaded bill. */
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [tdsAttention, setTdsAttention] = useState(false);
  const [gstAttention, setGstAttention] = useState(false);
  const [totalsAttention, setTotalsAttention] = useState(false);
  const [peek, setPeek] = useState<'number' | 'invoice' | null>(null);

  const resetGuard = useRef<Voucher | true | null>(null);
  const tdsSelectRef = useRef<HTMLSelectElement>(null);
  const numberInputRef = useRef<HTMLInputElement>(null);
  const totalsRef = useRef<HTMLElement>(null);
  const tdsAttentionTimer = useRef<number | undefined>(undefined);
  const gstAttentionTimer = useRef<number | undefined>(undefined);
  const totalsAttentionTimer = useRef<number | undefined>(undefined);
  const undoRef = useRef(new UndoStack<LineDraft[]>());
  /**
   * What counts as "the operator typed something": the editable fields, plus the
   * line rows. UI-only state (errors, dialogs, acknowledged gates, undo depth) is
   * deliberately absent, so opening a panel never looks like an unsaved voucher.
   */
  const draftSignature = useMemo(
    () =>
      JSON.stringify({
        type,
        voucherClassId,
        projectId,
        date,
        partyName,
        partyGstin,
        partyAddress,
        placeOfSupply,
        supplyOverride,
        rcm,
        lut,
        narration,
        paymentMode,
        amount,
        fromAccount,
        toAccount,
        debitAccount,
        creditAccount,
        consumptionLines,
        chequeNo,
        chequeDate,
        chequePayableAt,
        effectiveDate,
        reversesOn,
        optionalEntry,
        lines,
        currencyCode,
        fxRateInput,
        fxAmountInput,
        entryMode,
        alterReason,
        manualNumber,
        attachments,
        tdsSection,
        tdsNotApplicable,
        ewayBillNo,
        allocationPicks,
      }),
    [
      type, voucherClassId, projectId, date, partyName, partyGstin, partyAddress, placeOfSupply,
      supplyOverride, rcm, lut, narration, paymentMode, amount, fromAccount, toAccount,
      debitAccount, creditAccount, consumptionLines, chequeNo, chequeDate, chequePayableAt,
      effectiveDate, reversesOn, optionalEntry, lines, currencyCode, fxRateInput,
      fxAmountInput, entryMode, alterReason, manualNumber, attachments, tdsSection,
      tdsNotApplicable, ewayBillNo,
      allocationPicks,
    ],
  );
  const cleanSignature = useRef('');
  const [cleanToken, setCleanToken] = useState(0);
  const [dirty, setDirty] = useState(false);
  /** Bump after a reset/post so the next render establishes the clean baseline. */
  const markClean = () => setCleanToken((token) => token + 1);

  const dateRef = useRef<HTMLInputElement>(null);
  const firstChange = useRef(false);

  const meta = VOUCHER_META[type];
  // P-071 — the classes whose lines cover this type. Choosing one locks the heads below and
  // stamps the voucher with the class, which the store then checks before it writes anything.
  const voucherClasses = useMemo(() => dataset.voucherClasses ?? [], [dataset.voucherClasses]);
  const classChoices = useMemo(() => classesFor(voucherClasses, type), [voucherClasses, type]);
  const activeClass = classChoices.find((klass) => klass.id === voucherClassId) ?? null;
  const lockedLine = activeClass ? classLineFor(activeClass, type) : null;
  const inventory = meta.inventory;
  /** P-210 — rights read once per render so the form, the gates and the footer agree. */
  const maySave = can(alterTarget ? 'voucher.alter' : 'voucher.create');
  const mayPost = can('voucher.post');
  const mayApprovePayment = can('payment.approve');
  const documentKind =
    type === 'quotation' || type === 'delivery_challan' ? type : null;
  const partyAccount = useMemo(() => {
    const name = partyName.trim().toLowerCase();
    if (!name) return null;
    return (
      dataset.accounts.find((account) => account.name.trim().toLowerCase() === name) ?? null
    );
  }, [dataset.accounts, partyName]);
  /**
   * The tax mode follows the place of supply against the party's state. A GSTIN typed on
   * the voucher wins, then the selected party's master, and only then the company's own
   * state — so changing the place of supply, the party or its GSTIN re-splits the tax at
   * once instead of leaving the previous mode in place.
   */
  const partyStateCode =
    stateCodeFromGstin(partyGstin) ||
    (partyAccount?.stateCode ?? '').trim() ||
    stateCodeFromGstin(partyAccount?.gstin ?? '');
  const autoIntraState = partyStateCode
    ? placeOfSupply === partyStateCode
    : placeOfSupply === client.stateCode;
  const supplyType: SupplyType = supplyOverride || (autoIntraState ? 'intra' : 'inter');
  const intraState = supplyType === 'intra';
  /** A stale intra/inter override must not survive a change that re-derives the mode. */
  const resetAutoSupply = () => {
    setSupplyOverride((current) => (current === 'intra' || current === 'inter' ? '' : current));
  };
  const zeroRated = supplyType === 'export' || supplyType === 'sez';
  const lutZero = zeroRated && lut;
  const isStockJournal = type === 'stock_journal';
  const isPhysicalStock = type === 'physical_stock';

  const godownNames = useMemo(
    () => Array.from(new Set(['Main godown', ...dataset.godowns.map((godown) => godown.name)])),
    [dataset.godowns],
  );

  const bookByItem = useMemo(() => {
    const map = new Map<string, { bookQty: number; avgRate: number }>();
    for (const row of stockSummary(dataset, date)) {
      map.set(row.item.id, { bookQty: row.closingQty, avgRate: row.avgRate });
    }
    return map;
  }, [dataset, date]);

  const physicalSplit = useMemo(() => {
    if (!isPhysicalStock) return { surplus: [] as VoucherLine[], shortage: [] as VoucherLine[] };
    const surplus: VoucherLine[] = [];
    const shortage: VoucherLine[] = [];
    for (const line of lines) {
      const item = dataset.stockItems.find((entry) => entry.id === line.stockItemId);
      if (!item) continue;
      const counted = Math.max(0, toNumber(line.qty));
      if (counted <= 0) continue;
      const book = bookByItem.get(item.id) ?? { bookQty: 0, avgRate: item.openingRate };
      const difference = round2(counted - book.bookQty);
      if (difference === 0) continue;
      const base = {
        ledgerName: item.name,
        gstRate: 0,
        stockItemId: item.id,
        rate: book.avgRate,
        unit: item.unit,
        hsn: item.hsn,
        godown: line.godown || item.godown,
        batchNumber: line.batchNumber.trim() || undefined,
        expDate: (line.expDate || undefined) as ISODate | undefined,
        serialNumbers: line.serialsText
          .split(',')
          .map((serial) => serial.trim())
          .filter(Boolean),
      };
      if (difference > 0) {
        surplus.push({ ...base, quantity: difference, taxable: round2(difference * book.avgRate) });
      } else {
        shortage.push({
          ...base,
          quantity: Math.abs(difference),
          taxable: round2(Math.abs(difference) * book.avgRate),
        });
      }
    }
    return { surplus, shortage };
  }, [isPhysicalStock, lines, dataset.stockItems, bookByItem]);

  const physicalSurplusValue = round2(
    physicalSplit.surplus.reduce((sum, line) => sum + line.taxable, 0),
  );
  const physicalShortageValue = round2(
    physicalSplit.shortage.reduce((sum, line) => sum + line.taxable, 0),
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<VoucherType>).detail;
      if (detail && VOUCHER_META[detail]) setType(detail);
    };
    window.addEventListener(VOUCHER_TYPE_EVENT, handler);
    return () => window.removeEventListener(VOUCHER_TYPE_EVENT, handler);
  }, []);

  useEffect(() => {
    if (!firstChange.current) {
      firstChange.current = true;
      return;
    }
    if (resetGuard.current) {
      resetGuard.current = null;
      return;
    }
    // P-072 — the F12 default accounting entry for this type, if the company keeps one.
    // Only the ledger names are pre-filled; a default that also keyed an amount would put
    // money in the books that nobody entered. The operator overrides it on the voucher.
    const preset = dataset.defaults.find((entry) => entry.voucherType === type);
    // The grid is deliberately left alone. On the inventory types it carries stock items,
    // and on the money types the posting is built from the head fields below, so a default
    // that landed in the grid would be either wrong or ignored.
    setLines([makeLine()]);
    // Contra moves money out of one account and into another, and the engine reads the
    // first line as the account it leaves. So the default's credit head is the From side
    // and its debit head is the To side.
    setFromAccount(preset?.creditLedger ?? 'Cash');
    setToAccount(preset?.debitLedger ?? 'Bank');
    setDebitAccount(preset?.debitLedger ?? 'Office rent');
    setCreditAccount(preset?.creditLedger ?? 'Cash');
    setConsumptionLines([makeLine()]);
    setChequeNo('');
    setChequeDate('');
    setChequePayableAt('at-par');
    setEffectiveDate('');
    setReversesOn('');
    setOptionalEntry(false);
    setPartyName('');
    setPartyGstin('');
    setPartyAddress('');
    setSupplyOverride('');
    setRcm(false);
    setLut(false);
    setNarration(preset?.narration?.trim() || dataset.config.defaultNarration);
    setAmount('');
    setPartyError('');
    setGstinError('');
    setFormError('');
    setPosted(null);
    setEntryMode(modeForType(VOUCHER_META[type].inventory, dataset.config.entryMode));
    setAlterTarget(null);
    setManualNumber('');
    setAttachments([]);
    setIntakeNote(null);
    setAckedGates([]);
    setAllocationPicks({});
    setAllocationOpen(false);
    setTdsSection('');
    setTdsNotApplicable(false);
    setEwayBillNo('');
    setCurrencyCode(baseCurrency);
    setFxRateInput('');
    setFxAmountInput('');
    undoRef.current.clear();
    setUndoDepth(0);
    markClean();
  }, [type]);

  // A baseline is moved only when the form itself resets (mount, type change, an
  // alter load, a post, "New voucher"). Editing never moves it, which is what makes
  // the comparison below meaningful.
  useEffect(() => {
    cleanSignature.current = draftSignature;
    setDirty(false);
    setVoucherUnsaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanToken]);

  useEffect(() => {
    const next = draftSignature !== cleanSignature.current;
    setDirty(next);
    setVoucherUnsaved(next);
  }, [draftSignature]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => () => setVoucherUnsaved(false), []);

  /** UI-353 / P-075 — pour a saved voucher back into the entry drafts for an alter. */
  const lineToDraft = (line: VoucherLine): LineDraft => {
    const item =
      dataset.stockItems.find((entry) => entry.id === line.stockItemId) ??
      dataset.stockItems.find((entry) => entry.name === line.ledgerName);
    const qty = line.quantity ?? (line.rate ? line.taxable / line.rate : 1);
    return {
      id: uid('line'),
      stockItemId: item?.id ?? '',
      ledgerName: item ? item.name : line.ledgerName,
      description: line.description ?? item?.description ?? '',
      hsn: line.hsn ?? '',
      qty: qty ? String(round2(qty)) : '1',
      rate: String(line.rate ?? (item ? item.openingRate : '')),
      gstRate: line.gstRate ?? 0,
      godown: line.godown ?? '',
      batchNumber: line.batchNumber ?? '',
      expDate: line.expDate ?? '',
      serialsText: (line.serialNumbers ?? []).join(', '),
      note: line.narration ?? '',
    };
  };

  const loadAlter = (voucher: Voucher) => {
    resetGuard.current = voucher;
    setAlterTarget(voucher);
    setAlterReason('');
    setType(voucher.type);
    setDate(voucher.date);
    setPartyName(voucher.partyName);
    setPartyGstin(voucher.partyGstin ?? '');
    setPartyAddress(voucher.partyAddress ?? '');
    setSupplyOverride(
      voucher.supplyType && voucher.supplyType !== 'intra' ? voucher.supplyType : '',
    );
    if (voucher.supplyType === 'inter' && placeOfSupply === client.stateCode) {
      setPlaceOfSupply('27');
    } else if (voucher.supplyType === 'intra') {
      setPlaceOfSupply(client.stateCode);
    }
    setRcm(!!voucher.rcm);
    setLut(!!voucher.lut);
    setNarration(voucher.narration ?? '');
    setLines(voucher.lines.map(lineToDraft));
    setConsumptionLines(
      voucher.consumption && voucher.consumption.length
        ? voucher.consumption.map(lineToDraft)
        : [makeLine()],
    );
    setPaymentMode(voucher.paymentMode ?? 'bank');
    setChequeNo(voucher.cheque?.number ?? '');
    setChequeDate(voucher.cheque?.date ?? '');
    setChequePayableAt(voucher.cheque?.payableAt ?? 'at-par');
    setEffectiveDate(voucher.effectiveDate ?? '');
    setReversesOn(voucher.reversesOn ?? '');
    setOptionalEntry(Boolean(voucher.optional));
    setProjectId(voucher.projectId ?? '');
    setAttachments(voucher.attachments ?? []);
    setEntryMode(
      MODE_ALIASES[voucher.entryMode ?? ''] ??
        modeForType(VOUCHER_META[voucher.type].inventory, dataset.config.entryMode),
    );
    if (!VOUCHER_META[voucher.type].inventory) setAmount(String(voucher.total));
    setPartyError('');
    setGstinError('');
    setFormError('');
    setPosted(null);
    setManualNumber('');
    setAckedGates([]);
    setAllocationPicks({});
    setAllocationOpen(voucher.type === 'receipt' || voucher.type === 'payment');
    setTdsSection(voucher.tds?.[0]?.section ?? '');
    setTdsNotApplicable(Boolean(voucher.tdsNotApplicable));
    setEwayBillNo(voucher.ewayBillNo ?? '');
    setCurrencyCode(voucher.currency?.code ?? baseCurrency);
    setFxRateInput(voucher.currency ? String(voucher.currency.rate) : '');
    setFxAmountInput(voucher.currency ? String(voucher.currency.foreignAmount) : '');
    undoRef.current.clear();
    setUndoDepth(0);
    markClean();
  };

  useEffect(() => {
    window.sessionStorage.removeItem(PENDING_VOUCHER_KEY);
    const take = () => {
      const stored = window.sessionStorage.getItem(PENDING_VOUCHER_ALTER_KEY);
      if (!stored) return null;
      window.sessionStorage.removeItem(PENDING_VOUCHER_ALTER_KEY);
      return dataset.vouchers.find((voucher) => voucher.id === stored) ?? null;
    };
    const pending = take();
    const handoff = takeMasterHandoff();
    const resume = pending ? null : takeVoucherResume();
    if (pending) {
      loadAlter(pending);
    } else if (resume) {
      // The type watcher must not wipe the restored form — only the restored type may run.
      if (resume.type !== type) resetGuard.current = true;
      setType(resume.type);
      setVoucherClassId(resume.voucherClassId ?? '');
      setProjectId(resume.projectId ?? '');
      setDate(resume.date || today);
      setPartyName(resume.partyName ?? '');
      setPartyGstin(resume.partyGstin ?? '');
      setPartyAddress(resume.partyAddress ?? '');
      setPlaceOfSupply(resume.placeOfSupply || client.stateCode);
      setSupplyOverride(resume.supplyOverride ?? '');
      setRcm(Boolean(resume.rcm));
      setLut(Boolean(resume.lut));
      setNarration(resume.narration ?? dataset.config.defaultNarration);
      setPaymentMode(resume.paymentMode === 'cash' ? 'cash' : 'bank');
      setAmount(resume.amount ?? '');
      setFromAccount(resume.fromAccount ?? 'Cash');
      setToAccount(resume.toAccount ?? 'Bank');
      setDebitAccount(resume.debitAccount ?? 'Office rent');
      setCreditAccount(resume.creditAccount ?? 'Cash');
      setChequeNo(resume.chequeNo ?? '');
      setChequeDate(resume.chequeDate ?? '');
      setChequePayableAt(resume.chequePayableAt ?? 'at-par');
      setEffectiveDate(resume.effectiveDate ?? '');
      setReversesOn(resume.reversesOn ?? '');
      setOptionalEntry(Boolean(resume.optionalEntry));
      setRoundTotal(resume.roundTotal ?? true);
      setCurrencyCode(resume.currencyCode || baseCurrency);
      setFxRateInput(resume.fxRateInput ?? '');
      setFxAmountInput(resume.fxAmountInput ?? '');
      setEntryMode(
        MODE_ALIASES[resume.entryMode ?? ''] ??
          modeForType(VOUCHER_META[resume.type].inventory, dataset.config.entryMode),
      );
      setAlterReason(resume.alterReason ?? '');
      setManualNumber(resume.manualNumber ?? '');
      setAttachments(resume.attachments ?? []);
      setTdsSection(resume.tdsSection ?? '');
      setTdsNotApplicable(Boolean(resume.tdsNotApplicable));
      setEwayBillNo(resume.ewayBillNo ?? '');
      setAllocationPicks(resume.allocationPicks ?? {});
      const alter = resume.alterTargetId
        ? dataset.vouchers.find((voucher) => voucher.id === resume.alterTargetId) ?? null
        : null;
      if (alter) setAlterTarget(alter);

      let lines = resume.lines?.length ? resume.lines : [makeLine()];
      let consumption = resume.consumptionLines?.length
        ? resume.consumptionLines
        : [makeLine()];
      // The full master saved an account or item — drop it where the quick prompt would have.
      if (handoff?.pickName) {
        if (handoff.kind === 'account') {
          setPartyName(handoff.pickName);
          setPartyGstin(
            dataset.accounts.find((account) => account.id === handoff.pickId)?.gstin ?? '',
          );
          setPartyAddress('');
        } else {
          const item =
            dataset.stockItems.find((row) => row.id === handoff.pickId) ??
            dataset.stockItems.find((row) => row.name === handoff.pickName);
          if (item) {
            const landed = {
              stockItemId: item.id,
              ledgerName: item.name,
              description: item.description ?? '',
              hsn: item.hsn,
              rate: String(itemRateFor(item, resume.type.startsWith('purchase') ? 'purchase' : 'sales')),
              gstRate: item.gstRate,
            };
            const patch = (rows: LineDraft[]) => {
              if (!rows.length) return rows;
              const target = rows.find((row) => row.id === handoff.lineId) ?? rows[0];
              return rows.map((row) => (row === target ? { ...row, ...landed } : row));
            };
            if (handoff.side === 'consumption') {
              consumption = patch(consumption);
            } else {
              lines = patch(lines);
            }
          }
        }
      }
      setLines(lines);
      setConsumptionLines(consumption);
      // Deliberately no markClean: the resumed voucher is still unsaved work.
    }
    const handler = () => {
      const next = take();
      if (next) loadAlter(next);
    };
    window.addEventListener(VOUCHER_ALTER_EVENT, handler);
    if (!resume) markClean();
    return () => window.removeEventListener(VOUCHER_ALTER_EVENT, handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toVoucherLine = (line: LineDraft, gstRate: number): VoucherLine => {
    const item = dataset.stockItems.find((entry) => entry.id === line.stockItemId);
    const qty = Math.max(0, toNumber(line.qty));
    const rate = Math.max(0, toNumber(line.rate));
    const serials = line.serialsText
      .split(',')
      .map((serial) => serial.trim())
      .filter(Boolean);
    return {
      ledgerName: item?.name ?? line.ledgerName.trim(),
      description: line.description.trim() || item?.description?.trim() || undefined,
      taxable: round2(qty * rate),
      gstRate,
      stockItemId: item?.id,
      quantity: qty,
      rate,
      unit: item?.unit,
      hsn: line.hsn.trim() || item?.hsn,
      godown: line.godown || item?.godown,
      batchNumber: line.batchNumber.trim() || undefined,
      expDate: (line.expDate || undefined) as ISODate | undefined,
      serialNumbers: serials.length > 0 ? serials : undefined,
      narration: line.note.trim() || undefined,
    };
  };

  const normalizedLines: VoucherLine[] = useMemo(
    () =>
      lines.map((line) =>
        toVoucherLine(
          line,
          isStockJournal || entryMode === 'inventory_only' ? 0 : line.gstRate,
        ),
      ),
    [lines, isStockJournal, entryMode],
  );

  const normalizedConsumption: VoucherLine[] = useMemo(
    () => consumptionLines.map((line) => toVoucherLine(line, 0)),
    [consumptionLines],
  );

  const journalConsumed = round2(
    normalizedConsumption.reduce((sum, line) => sum + line.taxable, 0),
  );
  const journalProduced = round2(normalizedLines.reduce((sum, line) => sum + line.taxable, 0));

  const amountValue = round2(Math.max(0, toNumber(amount)));

  const totals = useMemo(() => {
    if (isStockJournal) {
      return {
        subtotal: journalConsumed,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: journalProduced || journalConsumed,
      };
    }
    if (isPhysicalStock) {
      const movement = round2(physicalSurplusValue + physicalShortageValue);
      return { subtotal: movement, cgst: 0, sgst: 0, igst: 0, total: movement };
    }
    const base = inventory
      ? computeVoucherTotals(normalizedLines, intraState)
      : { subtotal: amountValue, cgst: 0, sgst: 0, igst: 0, total: amountValue };
    if (lutZero) {
      return { subtotal: base.subtotal, cgst: 0, sgst: 0, igst: 0, total: base.subtotal };
    }
    // Bills are settled in whole rupees; the paise the rounded total moves are posted
    // to a Round Off ledger so the party account still agrees with the printed bill.
    const roundable =
      inventory &&
      roundTotal &&
      (type === 'sales' || type === 'credit_note' || type === 'purchase' || type === 'debit_note');
    return roundable ? { ...base, total: round2(Math.round(base.total)) } : base;
  }, [
    isStockJournal,
    isPhysicalStock,
    physicalSurplusValue,
    physicalShortageValue,
    journalConsumed,
    journalProduced,
    inventory,
    normalizedLines,
    intraState,
    amountValue,
    lutZero,
    roundTotal,
    type,
  ]);

  const roundDiff = round2(
    totals.total - (totals.subtotal + totals.cgst + totals.sgst + totals.igst),
  );

  /**
   * P-188 — the documents that may carry a foreign currency: the five that create or
   * settle a receivable or payable. Order-class papers stay in rupees, and a credit or
   * debit note inherits its currency by altering the bill it references, so the strip
   * is offered here rather than being forced onto every voucher type.
   */  const currencySupported =
    dataset.features.multiCurrency &&
    (type === 'sales' ||
      type === 'purchase' ||
      type === 'receipt' ||
      type === 'payment');
  const fxRateTyped = cleanRate(fxRateInput);
  const fxAmountTyped = cleanRate(fxAmountInput);
  const fxTable =
    currencyCode === baseCurrency ? null : rateOn(dataset, currencyCode, date);
  /** Nothing is published for the day and no override was typed, so there are no terms. */
  const fxTerms =
    currencySupported && currencyCode !== baseCurrency
      ? termsFor(dataset, currencyCode, date, totals.total, {
          rate: fxRateTyped ?? undefined,
          foreignAmount: fxAmountTyped ?? undefined,
        })
      : null;
  /** One honest line under the strip: what rate is being used and why. */
  const fxNote = (() => {
    if (currencyCode === baseCurrency) {
      return 'Rupee document. Pick a currency to bill a party outside India.';
    }
    if (!fxTable) {
      return `No standard rate published for ${currencyCode}. Add one on the Currency screen, or type the rate here.`;
    }
    if (!fxTerms) return 'Enter the voucher amount to see the currency terms.';
    const basis = fxRateTyped
      ? 'your rate on this voucher · the published curve is untouched'
      : fxTable.fallback
        ? `no rate on ${date}, using the earliest published point of ${fxTable.asOf}`
        : `published ${fxTable.asOf}`;
    return `1 ${currencyCode} = ₹${formatINRDecimal(fxTerms.rate)} · ${basis} · ${formatINRDecimal(
      fxTerms.foreignAmount,
    )} ${currencyCode} against ₹${formatINRDecimal(totals.total)}`;
  })();

  /**
   * F12 / P-022 numbering. Automatic keeps the series; manual and preserve let
   * the number be typed on a new voucher — an altered voucher always holds its
   * own number so the GSTR-1 Table 10 reference never moves.
   */
  const typedNumber = dataset.config.numbering !== 'automatic' && !alterTarget;
  const suggestedNumber = alterTarget
    ? alterTarget.number
    : documentKind
      ? nextOrderNumber(dataset.orders, documentKind, date)
      : nextVoucherNumber(dataset.vouchers, type, date);
  const nextNumber = typedNumber ? manualNumber.trim() || suggestedNumber : suggestedNumber;

  // --- §18.6 save gates -------------------------------------------------
  const stockNegatives = useMemo(() => {
    if (!inventory || isPhysicalStock) return [];
    const isOutbound = OUTBOUND_TYPES.includes(type) || isStockJournal;
    if (!isOutbound) return [];
    const need = new Map<string, number>();
    for (const line of isStockJournal ? normalizedConsumption : normalizedLines) {
      if (!line.stockItemId) continue;
      const qty = line.quantity ?? 0;
      if (qty <= 0) continue;
      need.set(line.stockItemId, (need.get(line.stockItemId) ?? 0) + qty);
    }
    // The voucher being altered already moved its own quantity, so add it back.
    const back = new Map<string, number>();
    if (alterTarget && (OUTBOUND_TYPES.includes(alterTarget.type) || alterTarget.type === 'stock_journal')) {
      const rows =
        alterTarget.type === 'stock_journal' ? (alterTarget.consumption ?? []) : alterTarget.lines;
      for (const line of rows) {
        if (line.stockItemId) {
          back.set(line.stockItemId, (back.get(line.stockItemId) ?? 0) + (line.quantity ?? 0));
        }
      }
    }
    const out: { item: string; shortfall: number }[] = [];
    for (const [itemId, qty] of need) {
      const item = dataset.stockItems.find((entry) => entry.id === itemId);
      if (!item) continue;
      const book = (bookByItem.get(itemId)?.bookQty ?? item.openingQty) + (back.get(itemId) ?? 0);
      const shortfall = round2(qty - book);
      if (shortfall > 0.001) out.push({ item: item.name, shortfall });
    }
    return out;
  }, [
    inventory,
    isPhysicalStock,
    isStockJournal,
    type,
    normalizedLines,
    normalizedConsumption,
    alterTarget,
    dataset.stockItems,
    bookByItem,
  ]);

  const partyLabelNow = partyName.trim();

  const exposure = useMemo(
    () => (partyLabelNow ? creditExposure(dataset, partyLabelNow, date) : null),
    [dataset, partyLabelNow, date],
  );

  const tdsApplicable =
    type === 'purchase' && dataset.features.tds && totals.subtotal >= TDS_ENTRY_THRESHOLD;

  /**
   * The TDS gate's fix is on this same form, so it must not navigate away and lose the
   * draft: scroll the section picker into view, focus it, and flash it so the operator
   * sees where to choose.
   */
  const revealTdsSection = () => {
    const select = tdsSelectRef.current;
    if (!select) return;
    select.scrollIntoView({ behavior: 'smooth', block: 'center' });
    select.focus({ preventScroll: true });
    setTdsAttention(true);
    window.clearTimeout(tdsAttentionTimer.current);
    tdsAttentionTimer.current = window.setTimeout(() => setTdsAttention(false), 2600);
  };

  useEffect(
    () => () => {
      window.clearTimeout(tdsAttentionTimer.current);
      window.clearTimeout(gstAttentionTimer.current);
      window.clearTimeout(totalsAttentionTimer.current);
    },
    [],
  );

  /**
   * Other gate fixes also live on this form (the number, the line's HSN, a tracked
   * batch). They move the operator to the field instead of rendering as dead text.
   */
  const focusFirstEmpty = (suffix: string) => {
    const fields = [
      ...document.querySelectorAll<HTMLInputElement>(`input[id$="${suffix}"]`),
    ];
    const field = fields.find((input) => !input.value.trim()) ?? fields[0];
    if (!field) return;
    field.scrollIntoView({ behavior: 'smooth', block: 'center' });
    field.focus({ preventScroll: true });
  };

  /** The line-vs-header mismatch is settled on the line's own GST slab. */
  const revealLineGst = () => {
    const select =
      document.querySelector<HTMLSelectElement>('#voucher-lines select[id$="-gst"]') ??
      [...document.querySelectorAll<HTMLSelectElement>('select[id$="-gst"]')].find(
        (element) => element.id !== 'quick-stock-gst',
      );
    if (!select) return;
    select.scrollIntoView({ behavior: 'smooth', block: 'center' });
    select.focus({ preventScroll: true });
    setGstAttention(true);
    window.clearTimeout(gstAttentionTimer.current);
    gstAttentionTimer.current = window.setTimeout(() => setGstAttention(false), 2600);
  };

  /** The unbalanced gate points at the totals card that carries the difference. */
  const revealTotals = () => {
    const card = totalsRef.current;
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTotalsAttention(true);
    window.clearTimeout(totalsAttentionTimer.current);
    totalsAttentionTimer.current = window.setTimeout(() => setTotalsAttention(false), 2600);
  };

  const focusFirstField = (suffix: string) => {
    const field = document.querySelector<HTMLInputElement>(`input[id$="${suffix}"]`);
    if (!field) return;
    field.scrollIntoView({ behavior: 'smooth', block: 'center' });
    field.focus({ preventScroll: true });
  };

  const useFreeNumber = () => {
    setManualNumber(nextFreeNumber(dataset, type, date));
    requestAnimationFrame(() => numberInputRef.current?.focus());
  };

  const batchFieldExists = normalizedLines.some(
    (line) =>
      !line.batchNumber &&
      dataset.stockItems.some((item) => item.id === line.stockItemId && item.batchTracking),
  );

  const gateDraft: DraftLike = {
    id: alterTarget?.id,
    type,
    number: nextNumber,
    date,
    partyName: partyLabelNow,
    partyGstin: partyGstin.trim().toUpperCase() || undefined,
    placeOfSupply: inventory && !isPhysicalStock ? placeOfSupply : undefined,
    subtotal: totals.subtotal,
    tax: round2(totals.cgst + totals.sgst + totals.igst),
    total: totals.total,
    roundOff: roundDiff || undefined,
    lines: normalizedLines.map((line) => ({
      ledgerName: line.ledgerName,
      taxable: line.taxable,
      // Under LUT the header tax is zero by design; the line may still print its
      // slab, so comparing it against the withheld header would always misfire.
      gstRate: lutZero ? 0 : line.gstRate,
      hsn: line.hsn,
      narration: line.narration,
    })),
    rcm: type === 'purchase' && rcm,
    tdsExpected: tdsApplicable && !tdsSection && !tdsNotApplicable,
    tdsSection: tdsSection || null,
    negatives: stockNegatives,
    creditLimit: exposure?.creditLimit ?? undefined,
    creditUsed:
      exposure && (type === 'sales' || type === 'delivery_challan')
        ? round2(exposure.outstanding + totals.total)
        : undefined,
  };

  const gateFindings = useMemo(
    () =>
      evaluateGates({
        dataset,
        draft: gateDraft,
        today,
        features: dataset.features,
        config: dataset.config,
        duplicateAcknowledged: ackedGates.includes('duplicate_invoice'),
        reApprovalNeeded: !!alterTarget?.approval && alterTarget.approval.decision === 'approved',
      }),
    // gateDraft is rebuilt every render; the inputs it derives from are the real deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      dataset,
      type,
      date,
      nextNumber,
      partyLabelNow,
      partyGstin,
      placeOfSupply,
      narration,
      lines,
      rcm,
      tdsSection,
      tdsNotApplicable,
      totals,
      lutZero,
      stockNegatives,
      exposure,
      alterTarget,
      ackedGates,
    ],
  );

  const blockingGates = gateFindings.filter(
    (finding) =>
      finding.blocks &&
      !ackedGates.includes(finding.id) &&
      // A stock journal converts goods, it does not balance money — the value
      // equation belongs to the posting types (§17.3 storage column).
      !(isStockJournal && (finding.id === 'unbalanced' || finding.id === 'tax_lines')),
  );

  const editWarning = alterTarget
    ? editConflict(alterTarget, client.ownerName || 'Author', nowISO()).message
    : '';

  const peekRows = useMemo(() => {
    if (peek === 'number') {
      const twin = duplicateNumber(dataset, type, nextNumber, alterTarget?.id);
      return twin ? [twin] : [];
    }
    if (peek === 'invoice') {
      return sameInvoiceMatches(dataset, {
        type,
        partyName: partyLabelNow,
        date,
        total: totals.total,
        exceptId: alterTarget?.id,
      });
    }
    return [];
  }, [peek, dataset, type, nextNumber, partyLabelNow, date, totals.total, alterTarget]);

  const narrationIdeas = useMemo(() => narrationLibrary(dataset, 6), [dataset]);

  // --- UI-340 / P-067 bill allocation ------------------------------------
  const settlement = type === 'receipt' || type === 'payment';

  const openBills = useMemo(() => {
    if (!settlement || !dataset.features.billwise || !partyLabelNow) return [] as BillRow[];
    const { bills } = buildBills(dataset, { asOf: date });
    const direction = type === 'receipt' ? 'receivable' : 'payable';
    return bills.filter(
      (bill) =>
        bill.direction === direction &&
        bill.partyName.trim().toLowerCase() === partyLabelNow.toLowerCase() &&
        bill.billType === 'invoice' &&
        bill.status !== 'settled' &&
        bill.status !== 'write-off' &&
        Math.abs(bill.outstanding) > 0.009,
    );
  }, [dataset, settlement, partyLabelNow, date, type]);

  const allocationPlan = useMemo(() => {
    if (!settlement || !openBills.length || amountValue <= 0) return null;
    const probe: Voucher = {
      id: alterTarget?.id ?? 'draft',
      clientId: client.id,
      number: nextNumber,
      type,
      date,
      partyName: partyLabelNow,
      lines: [],
      subtotal: amountValue,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: amountValue,
      createdAt: nowISO(),
    };
    return planAllocation(probe, openBills, amountValue, allocationMethod, {
      partyName: partyLabelNow,
      picks: allocationMethod === 'manual' ? allocationPicks : undefined,
    });
  }, [
    settlement,
    openBills,
    amountValue,
    allocationMethod,
    allocationPicks,
    alterTarget,
    client.id,
    nextNumber,
    type,
    date,
    partyLabelNow,
  ]);

  const partyOptions = useMemo(() => {
    const seen = new Set<string>();
    const rows: { value: string; label: string; keywords?: string }[] = [];
    for (const account of dataset.accounts) {
      const key = account.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push({
        value: account.name,
        label: `${account.name} · ${LEDGER_GROUP_LABEL[account.group]}`,
        keywords: `${account.alias ?? ''} ${account.gstin ?? ''} ${account.stateCode ?? ''}`,
      });
    }
    // Parties that only exist on an old voucher stay selectable, exactly as the free-text
    // field allowed before the picker became searchable.
    for (const voucher of dataset.vouchers) {
      const name = voucher.partyName?.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      rows.push({ value: name, label: name });
    }
    return rows;
  }, [dataset.accounts, dataset.vouchers]);

  const accountOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...dataset.accounts.map((account) => account.name),
          ...dataset.ledgers.map((entry) => entry.ledgerName),
        ]),
      ).sort(),
    [dataset.accounts, dataset.ledgers],
  );
  // The free "Service or ledger name" field suggests the services already billed, too.
  const ledgerSuggestions = useMemo(
    () =>
      Array.from(
        new Set([...accountOptions, ...serviceSuggestions.map((service) => service.name)]),
      ).sort(),
    [accountOptions, serviceSuggestions],
  );

  const postings = useMemo(() => {
    if (type === 'receipt') {
      return [
        { dr: paymentMode === 'cash' ? 'Cash' : 'Bank', cr: partyName.trim() || 'Party' },
      ];
    }
    if (type === 'payment') {
      return [
        { dr: partyName.trim() || 'Party', cr: paymentMode === 'cash' ? 'Cash' : 'Bank' },
      ];
    }
    if (type === 'contra') {
      return [{ dr: toAccount, cr: fromAccount }];
    }
    if (type === 'journal' || type === 'expense_report') {
      return [{ dr: debitAccount, cr: creditAccount }];
    }
    if (isStockJournal) {
      return [{ dr: 'Produced items', cr: 'Consumed items' }];
    }
    if (isPhysicalStock) {
      return [{ dr: 'Counted surplus', cr: 'Counted shortage' }];
    }
    return [];
  }, [type, paymentMode, partyName, fromAccount, toAccount, debitAccount, creditAccount, isStockJournal, isPhysicalStock]);

  // A class chosen on a contra means nothing on a sales bill, so moving the type away from
  // what the class covers drops it rather than leaving a stale name on the voucher.
  useEffect(() => {
    if (voucherClassId && !classChoices.some((klass) => klass.id === voucherClassId)) {
      setVoucherClassId('');
    }
  }, [voucherClassId, classChoices]);

  const applyVoucherClass = (id: string) => {
    setVoucherClassId(id);
    const klass = voucherClasses.find((row) => row.id === id);
    const line = klass ? classLineFor(klass, type) : null;
    if (!line) return;
    // A contra names its credit side as “From” and its debit side as “To”; journal and the
    // expense report read straight Dr/Cr. The stored line is always the Dr/Cr pair.
    if (type === 'contra') {
      setFromAccount(line.creditLedger);
      setToAccount(line.debitLedger);
    } else {
      setDebitAccount(line.debitLedger);
      setCreditAccount(line.creditLedger);
    }
    if (line.narration) setNarration(line.narration);
  };

  const patchLine = (id: string, patch: Partial<LineDraft>) => {
    setLines((previous) =>
      previous.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  };

  const patchConsumptionLine = (id: string, patch: Partial<LineDraft>) => {
    setConsumptionLines((previous) =>
      previous.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  };

  // UI-355 / P-207 — the undo stack is session-scoped and holds line-table snapshots.
  const snapshotLines = () => {
    undoRef.current.push(lines.map((line) => ({ ...line })));
    setUndoDepth(undoRef.current.depth);
  };

  const addLine = () => {
    snapshotLines();
    setLines((previous) => [...previous, makeLine()]);
  };

  const removeLastLine = () => {
    if (lines.length <= 1) return;
    snapshotLines();
    setLines((previous) => previous.slice(0, -1));
  };

  const undoLines = () => {
    const previous = undoRef.current.undo(lines.map((line) => ({ ...line })));
    if (!previous) {
      toast('Nothing to undo on this entry — the stack lives for the session only (UI-355)', 'default');
      return;
    }
    setLines(previous);
    setUndoDepth(undoRef.current.depth);
  };

  const redoLines = () => {
    const next = undoRef.current.redo(lines.map((line) => ({ ...line })));
    if (!next) return;
    setLines(next);
    setUndoDepth(undoRef.current.depth);
  };

  /** Link stored intake files to this voucher, skipping ones already linked. */
  const attachIntakeFiles = (files: IntakeFile[]) => {
    if (files.length === 0) return;
    const actor = client.ownerName || 'Author';
    setAttachments((previous) => {
      const known = new Set(previous.map((entry) => entry.fileId).filter(Boolean));
      const added = files
        .filter((file) => !known.has(file.id))
        .map((file) => intakeAttachment(file, actor));
      return added.length ? [...previous, ...added] : previous;
    });
  };

  /**
   * Pour a read document into the form. The type is switched first, and the reset guard
   * keeps that switch from wiping the fields filled immediately after it. Nothing is
   * saved here: the operator still presses Post to ledgers or Save as draft.
   */
  const applyIntakeResult = (result: IntakeResult, files: IntakeFile[]) => {
    const proposal = result.proposal;
    const nextType = proposal.voucherType;
    if (nextType !== type) {
      resetGuard.current = true;
      setType(nextType);
      setEntryMode(modeForType(VOUCHER_META[nextType].inventory, dataset.config.entryMode));
    }

    if (proposal.date) setDate(proposal.date);
    if (proposal.partyName) {
      setPartyName(proposal.partyName);
      setPartyAddress(proposal.partyAddress ?? '');
    }
    if (proposal.partyGstin) setPartyGstin(proposal.partyGstin);
    if (nextType === 'purchase' && proposal.ewayBillNo) setEwayBillNo(proposal.ewayBillNo);
    const gstinState = stateCodeFromGstin(proposal.partyGstin ?? '');
    if (gstinState) setPlaceOfSupply(gstinState);
    if (proposal.narration) setNarration(proposal.narration);

    attachIntakeFiles(files.length ? files : [result.file]);

    if (MONEY_INTAKE_TYPES.has(nextType)) {
      if (proposal.amount && proposal.amount > 0) setAmount(String(proposal.amount));
      const heads = proposal.ledger;
      if (nextType === 'contra') {
        if (heads.from) setFromAccount(heads.from);
        if (heads.to) setToAccount(heads.to);
      } else if (nextType === 'journal' || nextType === 'expense_report') {
        if (heads.debit) setDebitAccount(heads.debit);
        if (heads.credit) setCreditAccount(heads.credit);
      }
    } else if (!MANUAL_INTAKE_TYPES.has(nextType)) {
      const rows = proposal.lines.slice(0, 40).map((line) => {
        const match = dataset.stockItems.find(
          (item) => item.name.trim().toLowerCase() === line.description.trim().toLowerCase(),
        );
        const details = (line.details ?? []).join('\n').trim();
        return {
          ...makeLine(line.gstRate ?? 18),
          stockItemId: match?.id ?? '',
          ledgerName: match ? match.name : line.description,
          description: details || (match ? line.description : ''),
          hsn: line.hsn || match?.hsn || '',
          qty: String(line.qty > 0 ? line.qty : 1),
          rate: String(line.rate ?? line.amount),
        };
      });
      if (rows.length === 0) {
        // The reader promised "one line for the total" when rows could not be split.
        const base = proposal.taxable ?? proposal.amount ?? 0;
        if (base > 0) {
          const taxSum = (proposal.tax.cgst ?? 0) + (proposal.tax.sgst ?? 0) + (proposal.tax.igst ?? 0);
          const derived = proposal.taxable ? (taxSum / proposal.taxable) * 100 : 18;
          const gst = GST_RATES.find((rate) => Math.abs(rate - derived) < 0.5) ?? 18;
          rows.push({
            ...makeLine(gst),
            ledgerName: 'As per bill',
            description: proposal.invoiceNumber ? `Invoice ${proposal.invoiceNumber}` : '',
            qty: '1',
            rate: String(base),
          });
        }
      }
      if (rows.length > 0) setLines(rows);
    }

    setIntakeNote({
      title:
        files.length > 1
          ? `${files.length} pages of ${result.file.name}`
          : result.file.name,
      detail:
        proposal.ocr
          ? 'Read from a scan by OCR. Check every field, then post or save as draft.'
          : proposal.confidence === 'high'
            ? 'Read with high confidence. Check the fields, then post or save as draft.'
            : 'Read with some uncertainty. Check the fields before posting.',
      warnings: proposal.warnings,
    });
  };

  /** Attach-only path: the document is stored, the rows were not guessed. */
  const attachIntakeOnly = (files: IntakeFile[], result?: IntakeResult) => {
    attachIntakeFiles(files);
    const proposal = result?.proposal;
    if (proposal?.date && !date) setDate(proposal.date);
    if (proposal?.narration && !narration.trim()) setNarration(proposal.narration);
    setIntakeNote({
      title: files.length > 1 ? `${files.length} documents` : (files[0]?.name ?? 'Document'),
      detail:
        'Stored and linked to this voucher. The date and narration were filled where they could be read; type the rest from the document.',
      warnings: [],
    });
  };

  const pickAttachments = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const stored: IntakeFile[] = [];
    for (const file of Array.from(files)) {
      try {
        const result = await uploadIntakeFile(file, client.id, type);
        stored.push(result.file);
      } catch (error) {
        toast((error as Error)?.message ?? `${file.name} could not be attached.`, 'error');
      }
    }
    if (stored.length === 0) return;
    attachIntakeFiles(stored);
    toast(`${stored.length} document(s) stored with this voucher`, 'success');
  };

  const openQuickStock = (lineId: string, side: 'production' | 'consumption' = 'production') => {
    setQuickStockError('');
    setQuickStock({
      lineId,
      side,
      name: '',
      sku: '',
      description: '',
      gstCategory: 'HSN',
      hsn: '',
      unit: unitNames[0] ?? 'Nos',
      gstRate: '18',
      rate: '',
    });
  };

  const createAccountFromPicker = ({ name, base }: { name: string; base: string }) => {
    const existing = dataset.accounts.find(
      (account) => account.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      setPartyName(existing.name);
      setPartyGstin(existing.gstin ?? '');
      setPartyAddress('');
      resetAutoSupply();
      return { value: existing.name };
    }
    const custom = customGroup(masterLists, base);
    const group: LedgerGroup = custom
      ? custom.base
      : (LEDGER_GROUPS as string[]).includes(base)
        ? (base as LedgerGroup)
        : 'debtor';
    const debitGroups: LedgerGroup[] = ['debtor', 'asset', 'expense', 'bank', 'cash', 'stock'];
    const account: LedgerAccount = {
      id: uid('acc'),
      name,
      group,
      subGroup: custom?.name,
      openingBalance: 0,
      openingType: debitGroups.includes(group) ? 'dr' : 'cr',
    };
    dispatch({
      type: 'account/create',
      clientId: client.id,
      account,
      actor: workingAs?.name,
    });
    setPartyName(name);
    setPartyGstin('');
    setPartyAddress('');
    resetAutoSupply();
    toast(`${name} added to ledgers`, 'success');
    return { value: name };
  };

  const createGodown = (name: string) => {
    dispatch({ type: 'godown/create', clientId: client.id, name, actor: workingAs?.name });
    toast(`${name} godown created`, 'success');
  };

  /** Leave the half-typed voucher for a full master, keeping everything typed here. */
  const parkForMaster = (target: Omit<MasterHandoff, 'screen' | 'pickName' | 'pickId'>) => {
    saveVoucherResume({
      type,
      voucherClassId,
      projectId,
      date,
      partyName,
      partyGstin,
      partyAddress,
      placeOfSupply,
      supplyOverride,
      rcm,
      lut,
      narration,
      paymentMode,
      amount,
      fromAccount,
      toAccount,
      debitAccount,
      creditAccount,
      consumptionLines,
      chequeNo,
      chequeDate,
      chequePayableAt,
      effectiveDate,
      reversesOn,
      optionalEntry,
      lines,
      roundTotal,
      currencyCode,
      fxRateInput,
      fxAmountInput,
      entryMode,
      alterTargetId: alterTarget?.id ?? '',
      alterReason,
      manualNumber,
      attachments,
      tdsSection,
      tdsNotApplicable,
      ewayBillNo,
      allocationPicks,
    });
    stageMasterHandoff({ screen: 'voucher', ...target });
  };

  const saveQuickStock = () => {
    if (!quickStock) return;
    const name = quickStock.name.trim();
    if (!name) {
      setQuickStockError('Item name is required.');
      return;
    }
    const description = quickStock.description.trim();
    if (
      dataset.stockItems.some((entry) => entry.name.trim().toLowerCase() === name.toLowerCase())
    ) {
      setQuickStockError('A stock item with this name already exists.');
      return;
    }
    if (!can('stock.manage')) {
      setQuickStockError(
        `${workingAs?.name ?? 'This operator'} may not add stock items — the owner can grant Masters & stock under Security control.`,
      );
      return;
    }
    const item: StockItem = {
      id: uid('item'),
      name,
      sku: quickStock.sku.trim().toUpperCase() || name.slice(0, 6).toUpperCase(),
      description: description || undefined,
      gstCategory: quickStock.gstCategory,
      hsn: quickStock.hsn.trim() || '0000',
      unit: quickStock.unit,
      gstRate: toNumber(quickStock.gstRate),
      openingQty: 0,
      openingRate: round2(Math.max(0, toNumber(quickStock.rate))),
      reorderLevel: 0,
      godown: 'Main godown',
    };
    dispatch({ type: 'stock/create', clientId: client.id, item });
    snapshotLines();
    if (quickStock.side === 'consumption') {
      patchConsumptionLine(quickStock.lineId, {
        stockItemId: item.id,
        ledgerName: item.name,
        description,
        hsn: item.hsn,
        rate: quickStock.rate,
        gstRate: item.gstRate,
      });
    } else {
      patchLine(quickStock.lineId, {
        stockItemId: item.id,
        ledgerName: item.name,
        description,
        hsn: item.hsn,
        rate: quickStock.rate,
        gstRate: item.gstRate,
      });
    }
    toast(`${item.name} added to inventory`, 'success');
    setQuickStock(null);
  };

  /** A posted voucher is only announced after the cloud row holds it, so a reload in the
   *  next moment cannot take it back. The save keeps retrying in the background if the
   *  request fails; the local copy is already the operator's. */
  const saveBeforeConfirm = async () => {
    const stored = await flushCloudWithin();
    if (!stored) {
      toast(
        'The cloud copy did not answer — the entry is kept on this device and will retry.',
        'error',
      );
    }
    return stored;
  };

  const accept = async (asDraft = false) => {
    if (savingRef.current) return;
    setPartyError('');
    setGstinError('');
    setFormError('');

    // P-210 — a right the operator does not hold stops the save before validation.
    if (!maySave) {
      setFormError(
        `${workingAs?.name ?? 'This operator'} is not allowed to ${
          alterTarget ? 'alter' : 'create'
        } a voucher. The owner can grant the right under Security control (Alt+O).`,
      );
      return;
    }

    if (!date) {
      setFormError('Choose a voucher date.');
      return;
    }

    if ((inventory && !isStockJournal && !isPhysicalStock) || type === 'receipt' || type === 'payment') {
      if (!partyName.trim()) {
        setPartyError('Party name is required.');
        setFormError(
          type === 'receipt'
            ? 'Add who the money was received from.'
            : type === 'payment'
              ? 'Add who the money was paid to.'
              : 'Add the party name before accepting.',
        );
        return;
      }
    }

    if (inventory && partyGstin.trim() && !isValidGstin(partyGstin)) {
      setGstinError('GSTIN must look like 27AABCS1429B1Z1.');
      setFormError('The party GSTIN is not valid.');
      return;
    }

    // §18.6 — only the listed conditions may stop a save, and each arrives with its fix.
    if (blockingGates.length) {
      setFormError(
        `Blocked by ${blockingGates.length} save gate${
          blockingGates.length > 1 ? 's' : ''
        }: ${blockingGates.map((finding) => finding.condition).join(' · ')}`,
      );
      return;
    }

    if (allocationPlan?.overAllocated) {
      setFormError(
        'The bill allocation exceeds what the open bills can take — trim an amount (SPEC-130).',
      );
      return;
    }

    let voucherLines: VoucherLine[] = normalizedLines;
    let voucherConsumption: VoucherLine[] | undefined;
    let partyLabel = partyName.trim();

    if (isStockJournal) {
      const bad =
        normalizedLines.some((line) => !line.ledgerName || line.taxable <= 0) ||
        normalizedConsumption.some((line) => !line.ledgerName || line.taxable <= 0);
      if (bad) {
        setFormError(
          'Pick a stock item with a quantity and rate on every consumed and produced line.',
        );
        return;
      }
      if (journalConsumed <= 0 && journalProduced <= 0) {
        setFormError('A stock journal needs at least one consumed or produced item.');
        return;
      }
      voucherConsumption = normalizedConsumption;
    } else if (isPhysicalStock) {
      const counted = lines.filter(
        (line) => line.stockItemId && Math.max(0, toNumber(line.qty)) > 0,
      );
      if (counted.length === 0) {
        setFormError('Count at least one item with a quantity.');
        return;
      }
      const uncounted = lines.some((line) => line.stockItemId && toNumber(line.qty) <= 0);
      if (uncounted) {
        setFormError('Every counted row needs a quantity — remove blank rows first.');
        return;
      }
      voucherLines = physicalSplit.surplus;
      voucherConsumption = physicalSplit.shortage.length > 0 ? physicalSplit.shortage : undefined;
      partyLabel = 'Physical verification';
    } else if (inventory) {
      if (voucherLines.length === 0) {
        setFormError('Add at least one line.');
        return;
      }
      if (voucherLines.some((line) => !line.ledgerName)) {
        setFormError('Pick a stock item or name the service on every line.');
        return;
      }
      if (voucherLines.some((line) => line.taxable <= 0)) {
        setFormError('Every line needs a quantity and rate above zero.');
        return;
      }
    } else {
      if (amountValue <= 0) {
        setFormError('Enter an amount above zero.');
        return;
      }
      if (type === 'contra') {
        if (fromAccount.trim().toLowerCase() === toAccount.trim().toLowerCase()) {
          setFormError('From and To accounts must be different.');
          return;
        }
        partyLabel = `${fromAccount.trim()} → ${toAccount.trim()}`;
        voucherLines = [
          { ledgerName: fromAccount.trim(), taxable: amountValue, gstRate: 0 },
          { ledgerName: toAccount.trim(), taxable: amountValue, gstRate: 0 },
        ];
      } else if (type === 'journal' || type === 'expense_report') {
        if (debitAccount.trim().toLowerCase() === creditAccount.trim().toLowerCase()) {
          setFormError('Debit and credit accounts must be different.');
          return;
        }
        partyLabel = debitAccount.trim();
        voucherLines = [
          { ledgerName: debitAccount.trim(), taxable: amountValue, gstRate: 0 },
          { ledgerName: creditAccount.trim(), taxable: amountValue, gstRate: 0 },
        ];
      } else {
        voucherLines = [{ ledgerName: partyLabel, taxable: amountValue, gstRate: 0 }];
      }
    }

    const voucherId = alterTarget ? alterTarget.id : uid('vch');
    const reApproval =
      !!alterTarget?.approval && alterTarget.approval.decision === 'approved';
    const order: ErpOrder | undefined = documentKind && !alterTarget
      ? {
          id: uid('ord'),
          clientId: client.id,
          kind: documentKind,
          number: nextNumber,
          date,
          partyName: partyLabel,
          partyGstin: partyGstin.trim().toUpperCase() || undefined,
          validUntil: documentKind === 'quotation' ? addDays(date, 15) : undefined,
          lines: voucherLines,
          total: totals.total,
          status: 'open',
          notes: narration.trim() || undefined,
          createdAt: nowISO(),
        }
      : undefined;

    // P-210 — how the operator's rights reshape this save.
    const savedAsDraft = !alterTarget && meta.posting && !mayPost;
    const needsPaymentApproval =
      !alterTarget && !asDraft && (type === 'payment' || type === 'contra') && !mayApprovePayment;

    const voucher: Voucher = {
      // An alter keeps the fields the form does not own: IRN, e-way bill,
      // due date, cost centre and the approval record (§17.3 SPEC-123).
      ...alterTarget,
      id: voucherId,
      clientId: client.id,
      number: nextNumber,
      type,
      date,
      partyName: partyLabel,
      partyGstin: partyGstin.trim().toUpperCase() || undefined,
      partyAddress: partyAddress.trim() || undefined,
      narration: narration.trim() || undefined,
      lines: voucherLines,
      ...totals,
      createdAt: alterTarget?.createdAt ?? nowISO(),
      paymentMode:
        type === 'receipt' || type === 'payment' ? paymentMode : undefined,
      // P-210 — voucher.post decides whether the save reaches the ledger. An alter
      // keeps whatever posting state the voucher already had.
      posting: alterTarget
        ? (alterTarget.posting ?? meta.posting)
        : meta.posting && mayPost && !asDraft,
      orderId: order?.id,
      supplyType: inventory ? supplyType : undefined,
      rcm: type === 'purchase' && rcm ? true : undefined,
      lut: inventory && zeroRated && lut ? true : undefined,
      // P-188 — the rupee lines above are the books; this is what they were bought in.
      currency: fxTerms ?? alterTarget?.currency,
      consumption: voucherConsumption,
      cheque:
        (type === 'receipt' || type === 'payment') &&
        paymentMode === 'bank' &&
        chequeNo.trim()
          ? {
              number: chequeNo.trim(),
              date: (chequeDate || date) as ISODate,
              status: chequeDate && chequeDate > date ? 'pending' : undefined,
              // P-179 — kept apart from the clearing state so a status move from the
              // register never overwrites how the instrument is payable.
              payableAt: chequePayableAt,
            }
          : undefined,
      // P-063 and P-062 — only a date that falls after the entry is worth storing.
      // The blank case is exactly how every voucher behaved before the fields existed.
      effectiveDate:
        effectiveDate && effectiveDate > date ? (effectiveDate as ISODate) : undefined,
      reversesOn: reversesOn && reversesOn > date ? (reversesOn as ISODate) : undefined,
      optional: optionalEntry || undefined,
      // P-071 — the class the voucher was keyed under. The store refuses the save if the type
      // or the postings fall outside it, so the name on the voucher is always a true claim.
      voucherClass: activeClass?.id ?? alterTarget?.voucherClass,
      // P-036 — the store refuses an id the company does not hold, so this is a known project.
      projectId: projectId || alterTarget?.projectId,
      entryMode,
      attachments: attachments.length ? attachments : undefined,
      allocations: allocationPlan
        ? allocationPlan.allocations
        : (alterTarget?.allocations ?? []),
      status: alterTarget
        ? reApproval
          ? 'approval'
          : alterTarget.status
        : asDraft
          ? 'draft'
          : needsPaymentApproval
            ? 'approval'
            : savedAsDraft
              ? 'draft'
              : undefined,
      tds: tdsNotApplicable
        ? []
        : tdsSection
          ? [
              {
                id: uid('tds'),
                section: tdsSection,
                rate: sectionRate(tdsSection),
                base: totals.subtotal,
                amount: round2((totals.subtotal * sectionRate(tdsSection)) / 100),
                deducteeName: partyLabel,
                deducteePan: panFromGstin(partyGstin.trim().toUpperCase()) || '',
                quarter: quarterOf(date),
                natureOfPayment: sectionSubject(tdsSection),
              },
            ]
          : alterTarget?.tds,
      // The supplier's number belongs to their bill; a generated bill keeps its own record.
      ewayBillNo: type === 'purchase' ? ewayBillNo.trim() || undefined : alterTarget?.ewayBillNo,
      tdsNotApplicable: type === 'purchase' && tdsNotApplicable ? true : undefined,
    };

    if (alterTarget) {
      const statedReason = alterReason.trim();
      savingRef.current = true;
      setSaving(true);
      dispatch({
        type: 'voucher/alter',
        clientId: client.id,
        voucher,
        actor: workingAs?.name || client.ownerName || 'Author',
        reason: statedReason || undefined,
      });
      await saveBeforeConfirm();
      setPosted(voucher);
      markClean();
      toast(
        `${voucher.number} altered · alteration #${alterationCount(alterTarget) + 1}${
          reApproval ? ' · back for re-approval' : ''
        }${statedReason ? ` · reason on record` : ' · no reason recorded, so it shows up as unexplained (UI-353)'}`,
        statedReason ? 'success' : 'default',
      );
      setSaving(false);
      savingRef.current = false;
      return;
    }

    savingRef.current = true;
    setSaving(true);
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
      order,
      actor: workingAs?.name || client.ownerName || 'Author',
    });
    await saveBeforeConfirm();
    setPosted(voucher);
    markClean();
    toast(
      asDraft
        ? `${voucher.number} saved as a draft · nothing reached the ledger yet`
        : needsPaymentApproval
          ? `${voucher.number} saved · waiting for payment approval (${workingAs?.name ?? 'this role'} cannot approve payments)`
          : savedAsDraft
            ? `${voucher.number} saved as a draft · ${workingAs?.name ?? 'this role'} cannot post to the ledger`
            : meta.posting
              ? `${voucher.number} posted · ${formatINRDecimal(voucher.total)}${
                  voucher.currency
                    ? ` · ${formatINRDecimal(voucher.currency.foreignAmount)} ${voucher.currency.code}`
                    : ''
                }`
              : `${voucher.number} saved as ${meta.label.toLowerCase()}`,
      'success',
    );
    setSaving(false);
    savingRef.current = false;
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if (event.key === 'F2') {
        event.preventDefault();
        dateRef.current?.focus();
        return;
      }
      if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Insert') {
        event.preventDefault();
        addLine();
        return;
      }
      if (
        !typing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === 'Backspace'
      ) {
        event.preventDefault();
        removeLastLine();
        return;
      }
      // UI-355 — Ctrl+Z walks the line-table snapshots; inside a field the browser keeps text undo.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !typing) {
        event.preventDefault();
        undoLines();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !typing) {
        event.preventDefault();
        redoLines();
        return;
      }
      if (
        (event.altKey || event.metaKey) &&
        !event.ctrlKey &&
        event.key.toLowerCase() === 'b' &&
        settlement
      ) {
        event.preventDefault();
        setAllocationOpen((open) => !open);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !typing) {
        event.preventDefault();
        accept();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  const startNew = () => {
    setPosted(null);
    setAlterTarget(null);
    setManualNumber('');
    setAttachments([]);
    setIntakeNote(null);
    setAckedGates([]);
    setAllocationPicks({});
    setAllocationOpen(false);
    setTdsSection('');
    setTdsNotApplicable(false);
    setEwayBillNo('');
    undoRef.current.clear();
    setUndoDepth(0);
    setLines([makeLine()]);
    setConsumptionLines([makeLine()]);
    setChequeNo('');
    setChequeDate('');
    setChequePayableAt('at-par');
    setEffectiveDate('');
    setReversesOn('');
    setOptionalEntry(false);
    setPartyName('');
    setPartyGstin('');
    setPartyAddress('');
    setSupplyOverride('');
    setRcm(false);
    setLut(false);
    setNarration(dataset.config.defaultNarration);
    setAmount('');
    setPartyError('');
    setGstinError('');
    setFormError('');
    setCurrencyCode(baseCurrency);
    setFxRateInput('');
    setFxAmountInput('');
    markClean();
  };

  const shareText = posted
    ? documentMessage({
        from: client.businessName,
        label: VOUCHER_META[posted.type].label,
        number: posted.number,
        date: posted.date,
        amount: formatINRDecimal(posted.total),
        party: posted.partyName,
      })
    : '';

  const copyShare = () => {
    if (!shareText) return;
    void navigator.clipboard
      ?.writeText(shareText)
      .then(() => toast('Message copied', 'success'))
      .catch(() => toast('Could not copy the message', 'error'));
  };

  const sendWhatsApp = () => {
    const voucher = posted;
    if (!voucher || sharingPdf) return;
    setSharingPdf(true);
    deliverInvoiceOnWhatsApp(
      dataset,
      client,
      voucher,
      shareText,
      partyPhone(dataset.accounts, voucher.partyName),
    )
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

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1 rounded-sm border border-border bg-muted/50 p-1 sm:grid-cols-3 lg:grid-cols-5">
        {VOUCHER_ORDER.map((entry) => {
          const entryMeta = VOUCHER_META[entry];
          const active = type === entry;
          // P-071 — while a class is chosen, the desk may only raise the types that class lists.
          const outsideClass = activeClass
            ? !activeClass.lines.some((line) => line.voucherType === entry)
            : false;
          return (
            <button
              key={entry}
              type="button"
              aria-pressed={active}
              disabled={outsideClass && !active}
              title={outsideClass ? `“${activeClass?.name}” does not cover this type` : undefined}
              onClick={() => setType(entry)}
              className={cn(
                'flex items-center justify-between gap-1 rounded-sm px-2.5 py-2 text-left text-xs transition-colors sm:text-sm',
                active
                  ? 'bg-card font-medium text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
                outsideClass && !active && 'cursor-not-allowed opacity-40 hover:text-muted-foreground',
              )}
            >
              {entryMeta.label}
              <span className="rounded-sm border border-border px-1 font-mono text-[9px] text-muted-foreground">
                {entryMeta.shortcut}
              </span>
            </button>
          );
        })}
      </div>

      {alterTarget ? (
        <section className="rounded-sm border border-brand-amber/50 bg-brand-amber/10 px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="flex items-center gap-2 text-sm font-medium">
                <FileText className="size-4 shrink-0 text-brand-amber" />
                Altering {alterTarget.number} · alteration #
                {alterationCount(alterTarget) + 1}
              </p>
              <p className="max-w-3xl text-xs text-muted-foreground">
                The save runs through the alter path: number, date and IRN stay, the ledgers
                regenerate and the history gains a line (§17.3 SPEC-123). A wrong voucher is voided
                with a reason from the day book — it is never deleted from here.
              </p>
              <label className="block max-w-xl">
                <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Reason for this alteration
                </span>
                <Input
                  value={alterReason}
                  onChange={(event) => setAlterReason(event.target.value)}
                  placeholder="Price typed as 1,200 instead of 2,100"
                  aria-label="Reason for this alteration"
                  className="mt-1 h-9 text-sm"
                />
                <span className="mt-1 block text-[11px] text-muted-foreground">
                  {alterReason.trim()
                    ? 'Recorded on the entry and in its history line — the conduct summary counts this as explained.'
                    : 'Optional, but a change without a reason is the first thing an auditor asks about (UI-353).'}
                </span>
              </label>
              {documentKind ? (
                <p className="text-[11px] text-muted-foreground">
                  Document kind: the order snapshot keeps its original lines, only the voucher is
                  re-posted.
                </p>
              ) : null}
              {editWarning ? (
                <p className="text-[11px] font-medium text-brand-red">{editWarning}</p>
              ) : null}
            </div>
            <Button variant="secondary" size="sm" onClick={startNew}>
              Stop altering
            </Button>
          </div>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border bg-card px-3 py-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          Entry mode
        </span>
        {ENTRY_MODES.map((mode) => {
          const active = entryMode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              title={`${mode.rowMeans} — ${mode.useCase}. ${mode.effect}`}
              aria-pressed={active}
              onClick={() => setEntryMode(mode.id)}
              className={cn(
                'rounded-sm border px-2 py-1 text-xs transition-colors',
                active
                  ? 'border-brand-green/50 bg-brand-green/10 font-medium text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {mode.label}
            </button>
          );
        })}
        <span className="ml-auto max-w-lg text-[11px] text-muted-foreground">
          {entryMode === 'inventory_only' && inventory
            ? 'Stock moves, no tax lines — a journal must follow before the return is filed (UI-330).'
            : ENTRY_MODES.find((mode) => mode.id === entryMode)?.effect}
        </span>
      </div>

      <DocumentIntakePanel
        clientId={client.id}
        voucherType={type}
        attachOnlyType={MANUAL_INTAKE_TYPES.has(type)}
        onReview={applyIntakeResult}
        onAttach={attachIntakeOnly}
      />

      {intakeNote ? (
        <section className="rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <TriangleAlert className="size-3.5 shrink-0 text-brand-amber" />
            <span className="text-xs font-medium">{intakeNote.title}</span>
            <span className="text-[11px] text-muted-foreground">{intakeNote.detail}</span>
            <button
              type="button"
              onClick={() => setIntakeNote(null)}
              className="ml-auto text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              Dismiss
            </button>
          </div>
          {intakeNote.warnings.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-[11px] leading-relaxed text-brand-amber">
              {intakeNote.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {gateFindings.length ? (
        <section className="overflow-hidden rounded-sm border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <TriangleAlert
                className={cn(
                  'size-4',
                  blockingGates.length ? 'text-brand-red' : 'text-brand-amber',
                )}
              />
              Save gates
            </h2>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {blockingGates.length
                ? `${blockingGates.length} block this save`
                : 'nothing blocks this save'}
            </p>
          </div>
          <ul className="divide-y divide-border">
            {gateFindings.map((finding) => (
              <li
                key={finding.id}
                className="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium">
                    {finding.condition}
                    <span
                      className={cn(
                        'ml-2 rounded-sm px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em]',
                        finding.blocks && !ackedGates.includes(finding.id)
                          ? 'bg-brand-red/10 text-brand-red'
                          : 'bg-brand-amber/15 text-brand-amber',
                      )}
                    >
                      {finding.blocks ? 'blocks save' : 'warns'}
                      {ackedGates.includes(finding.id) ? ' · allowed once' : ''}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{finding.detail}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {GATE_ROUTES[finding.id] ? (
                    <a
                      href={GATE_ROUTES[finding.id]}
                      className={buttonClasses({ variant: 'link', size: 'sm' })}
                    >
                      {finding.fixLabel}
                    </a>
                  ) : finding.id === 'tds_section' ? (
                    <Button variant="link" size="sm" onClick={revealTdsSection}>
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 'duplicate_number' ? (
                    <Button variant="link" size="sm" onClick={useFreeNumber}>
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 'missing_hsn' ? (
                    <Button variant="link" size="sm" onClick={() => focusFirstEmpty('-hsn')}>
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 'tax_lines' ? (
                    <Button variant="link" size="sm" onClick={revealLineGst}>
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 'unbalanced' ? (
                    <Button variant="link" size="sm" onClick={revealTotals}>
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 'negative_stock' ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => focusFirstField(batchFieldExists ? '-batch' : '-qty')}
                    >
                      {finding.fixLabel}
                    </Button>
                  ) : finding.id === 're_approval' ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => void accept()}
                      disabled={saving}
                    >
                      {finding.fixLabel}
                    </Button>
                  ) : (
                    <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      {finding.fixLabel}
                    </span>
                  )}
                  {finding.id === 'duplicate_number' || finding.id === 'duplicate_invoice' ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() =>
                        setPeek(finding.id === 'duplicate_number' ? 'number' : 'invoice')
                      }
                    >
                      Show the twin
                    </Button>
                  ) : null}
                  {ACKABLE_GATES.has(finding.id) && !ackedGates.includes(finding.id) ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => setAckedGates((previous) => [...previous, finding.id])}
                    >
                      Allow once
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Dialog
        open={peek !== null}
        onClose={() => setPeek(null)}
        title={
          peek === 'number'
            ? 'That voucher number is already in the series'
            : 'Same party, same date, same amount'
        }
        description={
          peek === 'number'
            ? 'Two live vouchers on one number cannot be reconciled in GSTR-1 Table 10 (§17.4).'
            : 'A duplicate inside seven days is usually a re-key. Void the older bill, or accept this as a genuine second one.'
        }
        footer={
          <Button variant="secondary" size="sm" onClick={() => setPeek(null)}>
            Close
          </Button>
        }
      >
        <ul className="space-y-2">
          {peekRows.length === 0 ? (
            <li className="text-xs text-muted-foreground">
              Nothing else on file — the warning has cleared.
            </li>
          ) : null}
          {peekRows.map((row) => (
            <li key={row.id} className="rounded-sm border border-border px-3 py-2">
              <p className="font-mono text-xs">
                {row.number} · {row.date}
              </p>
              <p className="text-xs text-muted-foreground">
                {row.partyName} · {formatINRDecimal(row.total)} ·{' '}
                {VOUCHER_META[row.type].label}
              </p>
              {row.narration ? (
                <p className="mt-1 text-[11px] text-muted-foreground">&ldquo;{row.narration}&rdquo;</p>
              ) : null}
            </li>
          ))}
        </ul>
      </Dialog>

      <div className="grid gap-4 lg:grid-cols-[1fr_19rem]">
        <div className="space-y-4">
          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-2.5">
              <h2 className="font-serif text-base">
                {alterTarget ? `Alter · ${meta.label.toLowerCase()}` : `${meta.label} voucher`}
              </h2>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                {typedNumber ? (
                  <label className="flex items-center gap-2" htmlFor="voucher-number">
                    Number
                    <input
                      id="voucher-number"
                      ref={numberInputRef}
                      aria-label="Voucher number"
                      value={nextNumber}
                      onChange={(event) => setManualNumber(event.target.value)}
                      placeholder={suggestedNumber}
                      className="h-7 w-40 rounded-sm border border-border bg-card px-2 text-right font-mono text-[11px] normal-case tracking-normal focus-visible:border-primary focus-visible:outline-none"
                    />
                  </label>
                ) : (
                  <span>
                    {alterTarget ? 'Number held' : 'Next'} · {nextNumber}
                  </span>
                )}
                {!meta.posting ? <span>· document only</span> : null}
                {undoDepth > 0 ? (
                  <button
                    type="button"
                    onClick={undoLines}
                    className="inline-flex items-center gap-1 normal-case tracking-normal text-primary hover:underline"
                  >
                    <Undo2 className="size-3" />
                    Undo{undoDepth > 1 ? ` (${undoDepth})` : ''}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="grid gap-3 px-4 py-3.5 sm:grid-cols-2">
              <Field label="Date" htmlFor="voucher-date">
                <Input
                  ref={dateRef}
                  id="voucher-date"
                  type="date"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                  className="font-mono text-xs"
                />
              </Field>

              {/* P-063 — Tally keeps the day an entry is booked apart from the day it
                  takes effect. A blank here means the two are the same day, which is how
                  every voucher in the books already behaves. */}
              <Field
                label="Effective from (optional — a later date holds the entry as post-dated)"
                htmlFor="voucher-effective"
              >
                <Input
                  id="voucher-effective"
                  type="date"
                  value={effectiveDate}
                  min={date}
                  onChange={(event) => setEffectiveDate(event.target.value)}
                  className="font-mono text-xs"
                />
              </Field>
              {/* P-062 — a soft negative. The day book raises the mirror journal on this
                  date; the entry itself is never rewritten. */}
              <Field
                label="Reverses on (optional — an entry that unwinds itself)"
                htmlFor="voucher-reverses"
              >
                <Input
                  id="voucher-reverses"
                  type="date"
                  value={reversesOn}
                  min={date}
                  onChange={(event) => setReversesOn(event.target.value)}
                  className="font-mono text-xs"
                />
              </Field>
              {/* P-061 — Ctrl+L in BUSY. The entry keeps its number and stays in the day
                  book; nothing else in the books reads it. */}
              <label
                htmlFor="voucher-optional"
                className="flex items-center gap-2 self-end text-xs text-muted-foreground"
              >
                <input
                  type="checkbox"
                  id="voucher-optional"
                  checked={optionalEntry}
                  onChange={(event) => setOptionalEntry(event.target.checked)}
                  className="size-3.5 accent-[var(--color-primary)]"
                />
                Optional entry — numbered and visible, but it posts nothing
              </label>

              {inventory && !isPhysicalStock ? (
                <Field label="Place of supply" htmlFor="voucher-place">
                  <Select
                    id="voucher-place"
                    value={placeOfSupply}
                    onChange={(event) => {
                      resetAutoSupply();
                      setPlaceOfSupply(event.target.value);
                    }}
                  >
                    {INDIAN_STATES.map((entry) => (
                      <option key={entry.code} value={entry.code}>
                        {entry.code} — {entry.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

              {(inventory && !isPhysicalStock) || type === 'receipt' || type === 'payment' ? (
                <Field
                  label={
                    type === 'receipt'
                      ? 'Received from'
                      : type === 'payment'
                        ? 'Paid to'
                        : 'Party name'
                  }
                  htmlFor="voucher-party"
                  error={partyError}
                >
                  <MasterCombobox
                    dataAutofocus
                    id="voucher-party"
                    datalistId="voucher-parties"
                    ariaLabel={type === 'receipt' ? 'Received from' : type === 'payment' ? 'Paid to' : 'Party name'}
                    value={partyName}
                    options={partyOptions}
                    freeText
                    placeholder="Mehta Garments"
                    onChange={(text) => {
                      resetAutoSupply();
                      setPartyName(text);
                      setPartyAddress('');
                      setPartyError('');
                    }}
                    onSelect={(option) => {
                      resetAutoSupply();
                      setPartyError('');
                      setPartyName(option.value);
                      setPartyAddress('');
                      const account = dataset.accounts.find(
                        (entry) => entry.name === option.value,
                      );
                      setPartyGstin(account?.gstin ?? '');
                    }}
                    createLabel="+ Create new account…"
                    create={{
                      title: 'Create account',
                      description:
                        'A ledger for this party. The full Account Master holds credit limits, addresses and the rest.',
                      nameLabel: 'Account name',
                      namePlaceholder: 'Mehta Garments',
                      baseLabel: 'Group',
                      baseOptions: accountGroupOptions,
                      baseDefault:
                        type === 'purchase' || type === 'payment' || type === 'expense_report'
                          ? 'creditor'
                          : 'debtor',
                      submitLabel: 'Create & select',
                      existingNames: dataset.accounts.map((account) => account.name),
                      linkLabel: 'Open full Account Master',
                      onLink: ({ name }) => {
                        parkForMaster({ kind: 'account' });
                        requestAccountMaster({ create: true, draft: { name } });
                        navigate({ area: 'erp', erpScreen: 'accounts' });
                      },
                      onCreate: createAccountFromPicker,
                    }}
                  />
                </Field>
              ) : null}

              {(inventory && !isPhysicalStock) || type === 'receipt' || type === 'payment' ? (
                <Field
                  label="Party address (printed on the invoice)"
                  htmlFor="voucher-party-address"
                  hint="Read from an uploaded bill — check and correct it before printing"
                  className="sm:col-span-2"
                >
                  <textarea
                    id="voucher-party-address"
                    rows={3}
                    value={partyAddress}
                    onChange={(event) => setPartyAddress(event.target.value)}
                    placeholder="Street, area, city, PIN"
                    className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                  />
                </Field>
              ) : null}

              {/* F12 / P-064 — balances under the cursor, the Tally cursor info. */}
              {dataset.config.showBalancesUnderCursor && exposure ? (
                <div className="sm:col-span-2 -mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sm border border-border bg-muted/40 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  <span>
                    Outstanding <span className="text-foreground tabular-nums">{formatINRDecimal(exposure.outstanding)}</span>
                  </span>
                  {exposure.overdue > 0.009 ? (
                    <span className="text-brand-amber">
                      Overdue <span className="tabular-nums">{formatINRDecimal(exposure.overdue)}</span>
                    </span>
                  ) : null}
                  {exposure.advances > 0.009 ? (
                    <span>
                      Advances <span className="text-foreground tabular-nums">{formatINRDecimal(exposure.advances)}</span>
                    </span>
                  ) : null}
                  {exposure.creditLimit ? (
                    <span className={exposure.overLimit ? 'text-destructive' : undefined}>
                      Credit {exposure.utilisationPct ?? 0}% of {formatINRDecimal(exposure.creditLimit)}
                      {exposure.blocked ? ' · blocked' : ''}
                    </span>
                  ) : (
                    <span>No credit limit on this party</span>
                  )}
                </div>
              ) : null}

              {currencySupported ? (
                <div className="sm:col-span-2 space-y-2 rounded-sm border border-border bg-muted/30 px-3 py-3">
                  <div className="flex flex-wrap items-start gap-3">
                    <Field label="Original currency" htmlFor="voucher-currency" className="w-full sm:w-56">
                      <Select
                        id="voucher-currency"
                        value={currencyCode}
                        onChange={(event) => {
                          setCurrencyCode(event.target.value);
                          setFxRateInput('');
                          setFxAmountInput('');
                        }}
                        className="font-mono text-xs"
                      >
                        {dataset.currencies.map((currency) => (
                          <option key={currency.code} value={currency.code}>
                            {currency.code} · {currency.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {currencyCode !== baseCurrency ? (
                      <>
                        <Field label="Rate ₹" htmlFor="voucher-fx-rate" className="w-28">
                          <Input
                            id="voucher-fx-rate"
                            inputMode="decimal"
                            value={fxRateInput}
                            onChange={(event) =>
                              setFxRateInput(event.target.value.replace(/[^\d.]/g, ''))
                            }
                            placeholder={fxTable ? String(fxTable.rate) : '0.0000'}
                            className="font-mono tabular-nums"
                          />
                        </Field>
                        <Field
                          label={`${currencyCode} amount`}
                          htmlFor="voucher-fx-amount"
                          className="w-36"
                        >
                          <Input
                            id="voucher-fx-amount"
                            inputMode="decimal"
                            value={fxAmountInput}
                            onChange={(event) =>
                              setFxAmountInput(event.target.value.replace(/[^\d.]/g, ''))
                            }
                            placeholder={fxTerms ? String(fxTerms.foreignAmount) : '0.00'}
                            className="font-mono tabular-nums"
                          />
                        </Field>
                      </>
                    ) : null}
                  </div>
                  <p className="font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {fxNote}
                  </p>
                </div>
              ) : null}

              {inventory && !isPhysicalStock ? (
                <Field label="Party GSTIN (optional)" htmlFor="voucher-gstin" error={gstinError}>
                  <Input
                    id="voucher-gstin"
                    value={partyGstin}
                    onChange={(event) => {
                      resetAutoSupply();
                      setPartyGstin(event.target.value.toUpperCase().slice(0, 15));
                    }}
                    placeholder="27AABCM1234K1Z5"
                    className="font-mono text-xs uppercase"
                  />
                </Field>
              ) : null}

              {type === 'purchase' ? (
                <Field
                  label="Supplier’s e-Way Bill No. (optional)"
                  htmlFor="voucher-eway"
                  hint="Read from the supplier’s bill when it prints one — 12 digits"
                >
                  <Input
                    id="voucher-eway"
                    inputMode="numeric"
                    value={ewayBillNo}
                    onChange={(event) =>
                      setEwayBillNo(event.target.value.replace(/\D/g, '').slice(0, 12))
                    }
                    placeholder="123456789012"
                    className="font-mono text-xs"
                  />
                </Field>
              ) : null}

              {/* TDS is a decision on the bill, not a column to fill: a section, or a
                  named certification that nothing is withheld. It sits with the header
                  fields so it is reachable whatever entry mode the firm uses. */}
              {tdsApplicable ? (
                <div className="space-y-1.5 rounded-sm border border-border bg-muted/30 px-3 py-2.5 sm:col-span-2">
                  <label
                    htmlFor="voucher-tds-section"
                    className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                  >
                    TDS · this purchase is {formatINRDecimal(totals.subtotal)} — choose a
                    section, or certify none applies
                  </label>
                  <Select
                    id="voucher-tds-section"
                    ref={tdsSelectRef}
                    value={tdsSection}
                    disabled={tdsNotApplicable}
                    onChange={(event) => {
                      setTdsSection(event.target.value);
                      if (event.target.value) setTdsNotApplicable(false);
                    }}
                    className={cn(
                      'h-8 text-xs',
                      tdsAttention && 'ring-2 ring-brand-amber ring-offset-1 ring-offset-card',
                    )}
                  >
                    <option value="">Choose the section…</option>
                    {PURCHASE_SECTIONS.map((key) => (
                      <option key={key} value={key}>
                        {key} — {sectionSubject(key)} @ {sectionRate(key)}%
                      </option>
                    ))}
                  </Select>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      id="voucher-tds-none"
                      type="checkbox"
                      checked={tdsNotApplicable}
                      onChange={(event) => {
                        setTdsNotApplicable(event.target.checked);
                        if (event.target.checked) setTdsSection('');
                      }}
                      className="size-3.5 accent-[var(--color-primary)]"
                    />
                    No TDS applicable on this bill
                  </label>
                  {tdsSection ? (
                    <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-brand-green">
                      {formatINRDecimal(
                        round2((totals.subtotal * sectionRate(tdsSection)) / 100),
                      )}{' '}
                      deducted · lands in the TDS register as a recorded entry
                    </p>
                  ) : null}
                  {tdsNotApplicable ? (
                    <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-brand-green">
                      Certified · no section and no deduction on this bill
                    </p>
                  ) : null}
                </div>
              ) : null}

              {type === 'receipt' || type === 'payment' ? (
                <>
                  <Field label="Amount ₹" htmlFor="voucher-amount">
                    <Input
                      id="voucher-amount"
                      inputMode="decimal"
                      value={amount}
                      onChange={(event) =>
                        setAmount(event.target.value.replace(/[^\d.]/g, ''))
                      }
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                  </Field>
                  <Field label="Mode" htmlFor="voucher-mode">
                    <Select
                      id="voucher-mode"
                      value={paymentMode}
                      onChange={(event) =>
                        setPaymentMode(event.target.value as 'bank' | 'cash')
                      }
                    >
                      <option value="bank">Bank</option>
                      <option value="cash">Cash</option>
                    </Select>
                  </Field>
                  {paymentMode === 'bank' ? (
                    <>
                      <Field label="Cheque / UTR no. (optional)" htmlFor="voucher-cheque-no">
                        <Input
                          id="voucher-cheque-no"
                          value={chequeNo}
                          onChange={(event) => setChequeNo(event.target.value)}
                          placeholder="000431"
                          className="font-mono text-xs"
                        />
                      </Field>
                      <Field
                        label="Cheque date (optional — future dates become PDC)"
                        htmlFor="voucher-cheque-date"
                      >
                        <Input
                          id="voucher-cheque-date"
                          type="date"
                          value={chequeDate}
                          onChange={(event) => setChequeDate(event.target.value)}
                          className="font-mono text-xs"
                        />
                      </Field>
                      {/* P-179 — the instrument's character, not its clearing state. The
                          register moves the cheque; this only says how it may be paid. */}
                      <Field
                        label={`Payable at — ${PAYABLE_AT[chequePayableAt].note}`}
                        htmlFor="voucher-cheque-payable"
                      >
                        <Select
                          id="voucher-cheque-payable"
                          value={chequePayableAt}
                          onChange={(event) =>
                            setChequePayableAt(event.target.value as ChequePayableAt)
                          }
                        >
                          {(Object.keys(PAYABLE_AT) as ChequePayableAt[]).map((key) => (
                            <option key={key} value={key}>
                              {PAYABLE_AT[key].label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </>
                  ) : null}
                </>
              ) : null}

              {dataset.projects?.length ? (
                <Field
                  label="Project"
                  htmlFor="voucher-project"
                  hint={
                    (dataset.projects ?? []).find((project) => project.id === projectId)
                      ? `Booked to ${(dataset.projects ?? []).find((project) => project.id === projectId)?.name}`
                      : 'optional — a sales or purchase entry tagged to a job reports on its profit'
                  }
                  className="sm:col-span-2"
                >
                  <Select
                    id="voucher-project"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    <option value="">No project — this entry belongs to no job</option>
                    {(dataset.projects ?? []).map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                        {project.status === 'closed' ? ' · closed' : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

              {classChoices.length ? (
                <Field
                  label="Voucher class"
                  htmlFor="voucher-class"
                  hint={
                    activeClass
                      ? `Heads locked by “${activeClass.name}”${activeClass.note ? ` · ${activeClass.note}` : ''}`
                      : 'a restricted desk; choosing one locks the heads below'
                  }
                  className="sm:col-span-2"
                >
                  <Select
                    id="voucher-class"
                    value={voucherClassId}
                    onChange={(event) => applyVoucherClass(event.target.value)}
                  >
                    <option value="">No class — this desk may key any head</option>
                    {classChoices.map((klass) => (
                      <option key={klass.id} value={klass.id}>
                        {klass.name}
                        {klass.note ? ` · ${klass.note}` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

              {type === 'contra' ? (
                <>
                  <Field label="From account" htmlFor="contra-from">
                    <Input
                      id="contra-from"
                      list="voucher-accounts"
                      value={fromAccount}
                      onChange={(event) => setFromAccount(event.target.value)}
                      readOnly={lockedLine !== null}
                      className={cn('font-mono text-xs', lockedLine && 'bg-muted text-muted-foreground')}
                    />
                  </Field>
                  <Field label="To account" htmlFor="contra-to">
                    <Input
                      id="contra-to"
                      list="voucher-accounts"
                      value={toAccount}
                      onChange={(event) => setToAccount(event.target.value)}
                      readOnly={lockedLine !== null}
                      className={cn('font-mono text-xs', lockedLine && 'bg-muted text-muted-foreground')}
                    />
                  </Field>
                  <Field label="Amount ₹" htmlFor="contra-amount">
                    <Input
                      id="contra-amount"
                      inputMode="decimal"
                      value={amount}
                      onChange={(event) =>
                        setAmount(event.target.value.replace(/[^\d.]/g, ''))
                      }
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                  </Field>
                </>
              ) : null}

              {type === 'journal' || type === 'expense_report' ? (
                <>
                  <Field
                    label={type === 'expense_report' ? 'Expense head' : 'Debit account'}
                    htmlFor="journal-debit"
                  >
                    <Input
                      id="journal-debit"
                      list="voucher-accounts"
                      value={debitAccount}
                      onChange={(event) => setDebitAccount(event.target.value)}
                      readOnly={lockedLine !== null}
                      className={cn('font-mono text-xs', lockedLine && 'bg-muted text-muted-foreground')}
                    />
                  </Field>
                  <Field
                    label={type === 'expense_report' ? 'Paid from' : 'Credit account'}
                    htmlFor="journal-credit"
                  >
                    <Input
                      id="journal-credit"
                      list="voucher-accounts"
                      value={creditAccount}
                      onChange={(event) => setCreditAccount(event.target.value)}
                      readOnly={lockedLine !== null}
                      className={cn('font-mono text-xs', lockedLine && 'bg-muted text-muted-foreground')}
                    />
                  </Field>
                  <Field label="Amount ₹" htmlFor="journal-amount">
                    <Input
                      id="journal-amount"
                      inputMode="decimal"
                      value={amount}
                      onChange={(event) =>
                        setAmount(event.target.value.replace(/[^\d.]/g, ''))
                      }
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                  </Field>
                </>
              ) : null}

              <Field
                label="Narration (optional)"
                htmlFor="voucher-narration"
                className="sm:col-span-2"
              >
                <Input
                  id="voucher-narration"
                  value={narration}
                  onChange={(event) => setNarration(event.target.value)}
                  list="voucher-narrations"
                  placeholder={
                    inventory
                      ? 'Invoice for the current cycle'
                      : type === 'contra'
                        ? 'Cash deposited into bank'
                        : 'Adjustment note'
                  }
                />
              </Field>
              {narrationIdeas.length ? (
                <div className="sm:col-span-2 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    Used before
                  </span>
                  {narrationIdeas.map((idea) => (
                    <button
                      key={idea.narration}
                      type="button"
                      title={`Used ${idea.used}× · last on ${idea.lastUsed}`}
                      onClick={() => setNarration(idea.narration)}
                      className="rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-brand-green/50 hover:text-foreground"
                    >
                      {idea.narration.length > 34
                        ? `${idea.narration.slice(0, 34)}…`
                        : idea.narration}
                    </button>
                  ))}
                </div>
              ) : null}
              <datalist id="voucher-narrations">
                {narrationIdeas.map((idea) => (
                  <option key={idea.narration} value={idea.narration} />
                ))}
              </datalist>
            </div>
          </section>

          {inventory ? (
            <section className="rounded-sm border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                <div>
                  <h2 className="font-serif text-base">
                    {isStockJournal
                      ? 'Consumed and produced items'
                      : isPhysicalStock
                        ? 'Counted items'
                        : documentKind
                          ? 'Item lines'
                          : 'Item / ledger lines'}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {isStockJournal
                      ? 'Stock moves at cost · no GST on a stock journal'
                      : isPhysicalStock
                        ? 'Enter what you actually count — surplus and shortage post to stock automatically'
                        : `${intraState ? 'Intra-state' : 'Inter-state'} · ${stateName(placeOfSupply)} · ${intraState ? 'CGST + SGST' : 'IGST'}`}
                  </p>
                </div>
                {isStockJournal || isPhysicalStock ? null : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={lines.length >= 8}
                    onClick={addLine}
                  >
                    <Plus className="size-3.5" />
                    Add line
                  </Button>
                )}
              </div>

              {isStockJournal || isPhysicalStock ? null : (
                <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-border bg-muted/30 px-4 py-2.5">
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      Supply type
                    </span>
                    <Select
                      value={supplyType}
                      onChange={(event) =>
                        setSupplyOverride(event.target.value as SupplyType | '')
                      }
                      className="mt-1 h-8 text-xs"
                      aria-label="Supply type"
                    >
                      <option value="intra">Intra-state (CGST + SGST)</option>
                      <option value="inter">Inter-state (IGST)</option>
                      <option value="export">Export (zero-rated)</option>
                      <option value="sez">SEZ supply (zero-rated)</option>
                    </Select>
                  </label>
                  {zeroRated ? (
                    <label className="flex items-center gap-2 pb-1 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={lut}
                        onChange={(event) => setLut(event.target.checked)}
                        className="size-3.5 accent-[var(--color-primary)]"
                      />
                      Under LUT / without payment of tax
                    </label>
                  ) : null}
                  {type === 'purchase' ? (
                    <label className="flex items-center gap-2 pb-1 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={rcm}
                        onChange={(event) => setRcm(event.target.checked)}
                        className="size-3.5 accent-[var(--color-primary)]"
                      />
                      Reverse charge (RCM) — pay tax in cash
                    </label>
                  ) : null}
                  {lutZero ? (
                    <p className="pb-1 font-mono text-[10px] uppercase tracking-[0.14em] text-brand-amber">
                      Zero-rated · tax withheld
                    </p>
                  ) : null}
                </div>
              )}

              {/* P-166 — the pick list. A firm that bills by brand and size narrows four thousand
                  SKUs to the twelve on this order before it touches an item dropdown; the filter
                  only narrows what is offered, never what a line already carries. */}
              {dataset.attributes.length ? (
                <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    Pick by attribute
                  </span>
                  {dataset.attributes.map((dimension) => {
                    const values = usedAttributeValues(dataset.stockItems, dimension);
                    if (!values.length) return null;
                    return (
                      <Select
                        key={dimension.id}
                        aria-label={`Filter items by ${dimension.name}`}
                        value={attributeFilter[dimension.name] ?? ''}
                        onChange={(event) =>
                          setAttributeFilter((previous) => ({
                            ...previous,
                            [dimension.name]: event.target.value,
                          }))
                        }
                        className="h-8 min-w-28 text-xs"
                      >
                        <option value="">All {dimension.name.toLowerCase()}</option>
                        {values.map((row) => (
                          <option key={row.value} value={row.value}>
                            {row.value} ({row.items})
                          </option>
                        ))}
                      </Select>
                    );
                  })}
                  {attributeFilterOn ? (
                    <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {pickItems.length} of {dataset.stockItems.length} items
                      <button
                        type="button"
                        onClick={() => setAttributeFilter({})}
                        className="text-primary hover:underline"
                      >
                        Clear
                      </button>
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div id="voucher-lines" className="divide-y divide-border">
                {isPhysicalStock ? (
                  <>
                    {lines.map((line, index) => (
                      <VoucherLineRow
                        key={line.id}
                        line={line}
                        index={index}
                        stockItems={dataset.stockItems}
                        pickItems={pickItems}
                        godowns={godownNames}
                        onPatch={patchLine}
                        onRemove={() =>
                          setLines((previous) => previous.filter((entry) => entry.id !== line.id))
                        }
                        onQuickCreate={() => openQuickStock(line.id)}
                        onCreateGodown={createGodown}
                        showGst={false}
                        showHsn={false}
                        canRemove={lines.length > 1}
                        hideRate
                        bookInfo={line.stockItemId ? bookByItem.get(line.stockItemId) ?? null : null}
                      />
                    ))}
                    <div className="px-4 py-2">
                      <button
                        type="button"
                        disabled={lines.length >= 12}
                        onClick={addLine}
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Plus className="size-3.5" />
                        Add counted item
                      </button>
                    </div>
                  </>
                ) : isStockJournal ? (
                  <>
                    <div className="bg-muted/50 px-4 py-1.5">
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                        Consumed — stock out · {formatINRDecimal(journalConsumed)}
                      </p>
                    </div>
                    {consumptionLines.map((line, index) => (
                      <VoucherLineRow
                        key={line.id}
                        line={line}
                        index={index}
                        stockItems={dataset.stockItems}
                        pickItems={pickItems}
                        godowns={godownNames}
                        onPatch={patchConsumptionLine}
                        onRemove={() =>
                          setConsumptionLines((previous) =>
                            previous.filter((entry) => entry.id !== line.id),
                          )
                        }
                        onQuickCreate={() => openQuickStock(line.id, 'consumption')}
                        onCreateGodown={createGodown}
                        showGst={false}
                        showHsn={false}
                        canRemove={consumptionLines.length > 1}
                      />
                    ))}
                    <div className="px-4 py-2">
                      <button
                        type="button"
                        disabled={consumptionLines.length >= 8}
                        onClick={() =>
                          setConsumptionLines((previous) => [...previous, makeLine()])
                        }
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Plus className="size-3.5" />
                        Add consumed item
                      </button>
                    </div>
                    <div className="bg-muted/50 px-4 py-1.5">
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                        Produced — stock in · {formatINRDecimal(journalProduced)}
                      </p>
                    </div>
                    {lines.map((line, index) => (
                      <VoucherLineRow
                        key={line.id}
                        line={line}
                        index={index}
                        stockItems={dataset.stockItems}
                        pickItems={pickItems}
                        godowns={godownNames}
                        onPatch={patchLine}
                        onRemove={() =>
                          setLines((previous) =>
                            previous.filter((entry) => entry.id !== line.id),
                          )
                        }
                        onQuickCreate={() => openQuickStock(line.id)}
                        onCreateGodown={createGodown}
                        showGst={false}
                        showHsn={false}
                        canRemove={lines.length > 1}
                      />
                    ))}
                    <div className="px-4 py-2">
                      <button
                        type="button"
                        disabled={lines.length >= 8}
                        onClick={addLine}
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Plus className="size-3.5" />
                        Add produced item
                      </button>
                    </div>
                  </>
                ) : (
                  lines.map((line, index) => (
                    <VoucherLineRow
                      key={line.id}
                      line={line}
                      index={index}
                      stockItems={dataset.stockItems}
                      pickItems={pickItems}
                      services={serviceSuggestions}
                      godowns={godownNames}
                      onPatch={patchLine}
                      onRemove={() => {
                        snapshotLines();
                        setLines((previous) => previous.filter((entry) => entry.id !== line.id));
                      }}
                      onQuickCreate={() => openQuickStock(line.id)}
                      onCreateGodown={createGodown}
                      showGst={entryMode !== 'inventory_only'}
                      showHsn
                      canRemove={lines.length > 1}
                      priceKind={type.startsWith('purchase') ? 'purchase' : 'sales'}
                      gstAttention={gstAttention}
                    />
                  ))
                )}
              </div>
              <datalist id="voucher-ledgers">
                {ledgerSuggestions.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </section>
          ) : null}

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <h2 className="flex items-center gap-2 font-serif text-base">
                <Paperclip className="size-4 text-muted-foreground" />
                Supporting documents
              </h2>
              <label
                className={buttonClasses({
                  variant: 'secondary',
                  size: 'sm',
                  className: 'cursor-pointer',
                })}
              >
                <Plus className="size-3.5" />
                Attach
                <input
                  type="file"
                  multiple
                  accept=".pdf,.docx,.txt,.jpg,.jpeg,.png,.webp"
                  className="sr-only"
                  onChange={(event) => {
                    void pickAttachments(event.target.files);
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
            {attachments.length === 0 ? (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                Nothing linked. A bill, receipt or scan added here is stored on the server with the
                voucher and can be opened from this screen at any time.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {attachments.map((attachment) => (
                  <li
                    key={attachment.id}
                    className="flex items-center justify-between gap-3 px-4 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium">{attachment.name}</p>
                      <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                        {attachment.mime || 'file'} ·{' '}
                        {(attachment.size / 1024).toFixed(0)} KB · {attachment.addedBy}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {attachment.fileId ? (
                        <a
                          href={intakeFileUrl(attachment.fileId)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          Open
                        </a>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((previous) =>
                            previous.filter((entry) => entry.id !== attachment.id),
                          )
                        }
                        aria-label={`Detach ${attachment.name}`}
                        className="text-muted-foreground transition-colors hover:text-brand-red"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {settlement && dataset.features.billwise ? (
            <section className="rounded-sm border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                <h2 className="flex items-center gap-2 font-serif text-base">
                  <Link2 className="size-4 text-muted-foreground" />
                  Bill allocation
                  <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    Alt+B
                  </span>
                </h2>
                <div className="flex items-center gap-2">
                  <Select
                    value={allocationMethod}
                    onChange={(event) => setAllocationMethod(event.target.value as AllocationMethod)}
                    aria-label="Allocation method"
                    className="h-8 w-36 text-xs"
                  >
                    {ALLOCATION_METHODS.map((method) => (
                      <option key={method.id} value={method.id}>
                        {method.label} — {method.means}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAllocationOpen((open) => !open)}
                  >
                    {allocationOpen ? 'Hide bills' : 'Pick bills'}
                  </Button>
                </div>
              </div>
              {allocationOpen ? (
                <div className="space-y-2 px-4 py-3">
                  {openBills.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {partyLabelNow
                        ? `${partyLabelNow} has no open ${
                            type === 'receipt' ? 'receivables' : 'payables'
                          } — the money stays an advance until a bill is booked (UI-340).`
                        : 'Name the party first and the open bills appear here.'}
                    </p>
                  ) : (
                    <>
                      <ul className="divide-y divide-border rounded-sm border border-border">
                        {openBills.slice(0, 12).map((bill) => {
                          const planned = allocationPlan?.picked.find(
                            (entry) => entry.number === bill.number,
                          );
                          const manual = allocationPicks[bill.number];
                          return (
                            <li
                              key={bill.id}
                              className="flex items-center justify-between gap-3 px-3 py-1.5"
                            >
                              <div className="min-w-0">
                                <p className="font-mono text-[11px]">
                                  {bill.number} · {bill.date}
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  outstanding {formatINRDecimal(bill.outstanding)}
                                  {bill.ageDays > 0 ? ` · ${bill.ageDays}d past due` : ''}
                                </p>
                              </div>
                              {allocationMethod === 'manual' ? (
                                <Input
                                  inputMode="decimal"
                                  value={manual === undefined ? '' : String(manual)}
                                  onChange={(event) =>
                                    setAllocationPicks((previous) => ({
                                      ...previous,
                                      [bill.number]: Math.max(
                                        0,
                                        toNumber(event.target.value.replace(/[^\d.]/g, '')),
                                      ),
                                    }))
                                  }
                                  placeholder="0.00"
                                  aria-label={`Amount against ${bill.number}`}
                                  className="h-7 w-24 text-right font-mono text-xs"
                                />
                              ) : (
                                <span className="font-mono text-xs tabular-nums text-brand-green">
                                  {planned ? `- ${formatINRDecimal(planned.amount)}` : ''}
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {allocationPlan ? (
                        <p className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                          <span>
                            Applied {formatINRDecimal(allocationPlan.applied)} · residual{' '}
                            {formatINRDecimal(allocationPlan.residual)} as{' '}
                            {allocationPlan.residualKind}
                          </span>
                          {allocationPlan.overAllocated ? (
                            <span className="text-brand-red">
                              Over-allocated — an allocation may not exceed its bill by more than
                              ₹1 (SPEC-130)
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>
              ) : (
                <p className="px-4 py-2 text-[11px] text-muted-foreground">
                  {allocationPlan
                    ? `${formatINRDecimal(allocationPlan.applied)} settles ${
                        allocationPlan.picked.length
                      } bill(s); ${formatINRDecimal(allocationPlan.residual)} stays as ${
                        allocationPlan.residualKind
                      }.`
                    : 'Enter the party and the amount and the allocation is planned automatically.'}
                </p>
              )}
            </section>
          ) : null}

          {formError ? (
            <p
              role="alert"
              className="rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2 text-xs text-brand-red"
            >
              {formError}
            </p>
          ) : null}
        </div>

        <aside className="space-y-3">
          <section
            ref={totalsRef}
            className={cn(
              'rounded-sm border border-border bg-card',
              totalsAttention &&
                'ring-2 ring-brand-amber ring-offset-1 ring-offset-background',
            )}
          >
            <div className="border-b border-border px-4 py-2.5">
              <h2 className="font-serif text-base">{meta.label} totals</h2>
            </div>
            <dl className="space-y-1.5 px-4 py-3.5 text-xs">
              {isStockJournal ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Consumed</dt>
                    <dd className="font-mono tabular-nums">
                      {formatINRDecimal(journalConsumed)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Produced</dt>
                    <dd className="font-mono tabular-nums">
                      {formatINRDecimal(journalProduced)}
                    </dd>
                  </div>
                </>
              ) : isPhysicalStock ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Surplus value</dt>
                    <dd className="font-mono tabular-nums text-brand-green">
                      {formatINRDecimal(physicalSurplusValue)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Shortage value</dt>
                    <dd className="font-mono tabular-nums text-brand-red">
                      {formatINRDecimal(physicalShortageValue)}
                    </dd>
                  </div>
                </>
              ) : inventory ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Subtotal</dt>
                    <dd className="font-mono tabular-nums">
                      {formatINRDecimal(totals.subtotal)}
                    </dd>
                  </div>
                  {intraState ? (
                    <>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">CGST</dt>
                        <dd className="font-mono tabular-nums">{formatINRDecimal(totals.cgst)}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">SGST</dt>
                        <dd className="font-mono tabular-nums">{formatINRDecimal(totals.sgst)}</dd>
                      </div>
                    </>
                  ) : (
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">IGST</dt>
                      <dd className="font-mono tabular-nums">{formatINRDecimal(totals.igst)}</dd>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Amount</dt>
                  <dd className="font-mono tabular-nums">{formatINRDecimal(amountValue)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3 border-t border-border pt-2 text-sm font-medium">
                <dt>
                  {isStockJournal
                    ? 'Journal value'
                    : isPhysicalStock
                      ? 'Adjustment value'
                      : 'Total'}
                </dt>
                <dd className="font-mono tabular-nums">{formatINRDecimal(totals.total)}</dd>
              </div>
              {inventory &&
              (type === 'sales' ||
                type === 'credit_note' ||
                type === 'purchase' ||
                type === 'debit_note') ? (
                <div className="flex items-center justify-between gap-3 text-muted-foreground">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={roundTotal}
                      onChange={(event) => setRoundTotal(event.target.checked)}
                    />
                    Round off
                  </label>
                  <dd className="font-mono tabular-nums">
                    {roundDiff === 0
                      ? '—'
                      : `${roundDiff > 0 ? '+' : '−'}${formatINRDecimal(Math.abs(roundDiff))}`}
                  </dd>
                </div>
              ) : null}
              {fxTerms ? (
                <div className="flex justify-between gap-3">
                  <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    In {fxTerms.code}
                  </dt>
                  <dd className="font-mono tabular-nums">
                    {formatINRDecimal(fxTerms.foreignAmount)} {fxTerms.code}
                  </dd>
                </div>
              ) : null}
              {isStockJournal && journalConsumed !== journalProduced ? (
                <p className="pt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-brand-amber">
                  Value difference posts to stock adjustment
                </p>
              ) : null}
              {isPhysicalStock ? (
                <p className="pt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  Surplus debits stock · shortage credits it at weighted-average cost
                </p>
              ) : null}
            </dl>
            {postings.length > 0 ? (
              <div className="border-t border-border px-4 py-2.5">
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Ledger postings
                </p>
                {postings.map((posting, index) => (
                  <p key={index} className="mt-1 font-mono text-[10px] text-muted-foreground">
                    Dr {posting.dr} · Cr {posting.cr}
                  </p>
                ))}
              </div>
            ) : null}
            <div className="border-t border-border px-4 py-3">
              {!maySave ? (
                <p className="mb-2 flex items-start gap-1.5 rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-2 py-1.5 text-[10px] leading-snug text-brand-amber">
                  <TriangleAlert className="mt-px size-3 shrink-0" />
                  <span>
                    {workingAs?.name ?? 'This operator'} is not allowed to{' '}
                    {alterTarget ? 'alter' : 'create'} vouchers. Saving is disabled — the owner
                    changes this under Security control (Alt+O).
                  </span>
                </p>
              ) : !documentKind && meta.posting && !mayPost && !alterTarget ? (
                <p className="mb-2 flex items-start gap-1.5 rounded-sm border border-border bg-muted/50 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                  <TriangleAlert className="mt-px size-3 shrink-0" />
                  <span>
                    {workingAs?.name ?? 'This operator'} holds no posting right — the voucher
                    saves as a draft for someone who can post.
                  </span>
                </p>
              ) : !alterTarget &&
                (type === 'payment' || type === 'contra') &&
                !mayApprovePayment ? (
                <p className="mb-2 flex items-start gap-1.5 rounded-sm border border-border bg-muted/50 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                  <TriangleAlert className="mt-px size-3 shrink-0" />
                  <span>
                    {workingAs?.name ?? 'This operator'} cannot approve payments — the voucher
                    goes to the approval queue in the day book.
                  </span>
                </p>
              ) : null}
              <Button className="w-full" onClick={() => void accept()} disabled={!maySave || saving}>
                {saving ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : documentKind ? (
                  <FileText className="size-3.5" />
                ) : (
                  <Check className="size-3.5" />
                )}
                {saving
                  ? 'Saving…'
                  : documentKind
                    ? `Save ${meta.label.toLowerCase()}`
                    : meta.posting
                      ? 'Post to ledgers'
                      : 'Accept voucher'}
              </Button>
              {!alterTarget && meta.posting ? (
                <Button
                  variant="secondary"
                  className="mt-1.5 w-full"
                  onClick={() => void accept(true)}
                  disabled={!maySave || saving}
                >
                  Save as draft
                </Button>
              ) : null}
              <a
                href={documentKind ? '#/erp/orders' : '#/erp/daybook'}
                className={buttonClasses({
                  variant: 'ghost',
                  size: 'sm',
                  className: 'mt-1.5 w-full',
                })}
              >
                Cancel
              </a>
              <p className="mt-2 text-center font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                Ctrl+A accept · F2 date · F8 sales · F9 purchase
              </p>
            </div>
          </section>

          <div className="rounded-sm border border-border bg-muted/40 px-3.5 py-3 text-[11px] leading-relaxed text-muted-foreground">
            {documentKind
              ? 'Quotations and challans are saved as documents. Convert them to a sales invoice from Orders & challans to post stock and ledgers.'
              : meta.posting
                ? `Posting writes the voucher and balanced ${VOUCHER_META[type].label.toLowerCase()} ledger entries in one step. Sequence is generated from existing vouchers.`
                : 'This voucher posts to the ledger.'}
          </div>
        </aside>
      </div>

      <datalist id="voucher-accounts">
        {accountOptions.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>

      <Dialog
        open={Boolean(quickStock)}
        onClose={() => setQuickStock(null)}
        title="Create stock item"
        description="Saved to inventory and added to this voucher line."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setQuickStock(null)}>
              Cancel
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                parkForMaster({
                  kind: 'item',
                  lineId: quickStock?.lineId,
                  side: quickStock?.side === 'consumption' ? 'consumption' : 'line',
                });
                requestItemMaster({
                  create: true,
                  draft: {
                    name: quickStock?.name ?? '',
                    sku: quickStock?.sku ?? '',
                    description: quickStock?.description ?? '',
                    gstCategory: quickStock?.gstCategory ?? 'HSN',
                    hsn: quickStock?.hsn ?? '',
                    unit: quickStock?.unit,
                    gstRate: quickStock?.gstRate,
                    salesPrice: quickStock?.rate,
                  },
                });
                setQuickStock(null);
                navigate({ area: 'erp', erpScreen: 'items' });
              }}
            >
              Open full item master
            </Button>
            <Button size="sm" onClick={saveQuickStock}>
              Create &amp; add
            </Button>
          </>
        }
      >
        {quickStock ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Item name" htmlFor="quick-stock-name" error={quickStockError}>
                <Input
                  data-autofocus
                  id="quick-stock-name"
                  value={quickStock.name}
                  onChange={(event) =>
                    setQuickStock({ ...quickStock, name: event.target.value })
                  }
                  placeholder="Cotton shirts"
                />
              </Field>
              <Field label="SKU (optional)" htmlFor="quick-stock-sku">
                <Input
                  id="quick-stock-sku"
                  value={quickStock.sku}
                  onChange={(event) =>
                    setQuickStock({ ...quickStock, sku: event.target.value.toUpperCase() })
                  }
                  placeholder="CS-001"
                  className="font-mono text-xs uppercase"
                />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Item description (optional)" htmlFor="quick-stock-description" hint="Copied to the voucher line and printed on the invoice when filled.">
                  <textarea
                    id="quick-stock-description"
                    rows={2}
                    value={quickStock.description}
                    onChange={(event) =>
                      setQuickStock({ ...quickStock, description: event.target.value })
                    }
                    placeholder="Mens cotton full-sleeve shirt, 40s count"
                    className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                  />
                </Field>
              </div>
              <Field label="GST category" htmlFor="quick-stock-gst-category">
                <Select
                  id="quick-stock-gst-category"
                  value={quickStock.gstCategory}
                  onChange={(event) =>
                    setQuickStock({
                      ...quickStock,
                      gstCategory: event.target.value as 'HSN' | 'SAC',
                    })
                  }
                  className="text-xs"
                >
                  <option value="HSN">HSN — goods</option>
                  <option value="SAC">SAC — services</option>
                </Select>
              </Field>
              <Field
                label={quickStock.gstCategory === 'SAC' ? 'SAC (optional)' : 'HSN (optional)'}
                htmlFor="quick-stock-hsn"
              >
                <Input
                  id="quick-stock-hsn"
                  inputMode="numeric"
                  value={quickStock.hsn}
                  onChange={(event) =>
                    setQuickStock({
                      ...quickStock,
                      hsn: event.target.value.replace(/[^\d]/g, '').slice(0, 8),
                    })
                  }
                  placeholder={quickStock.gstCategory === 'SAC' ? '9983' : '6205'}
                  className="font-mono text-xs"
                />
              </Field>
              <Field
                label="Unit"
                htmlFor="quick-stock-unit"
                hint={`GST return prints ${uqcFor(quickStock.unit, dataset.units)}`}
              >
                <CreatableSelect
                  id="quick-stock-unit"
                  value={quickStock.unit}
                  onChange={(unit) => setQuickStock({ ...quickStock, unit })}
                  options={unitNames.map((unit) => ({ value: unit, label: unit }))}
                  createLabel="+ Create new unit…"
                  create={{
                    title: 'Create unit of measure',
                    description: 'The GST code is what GSTR-1 prints for this unit.',
                    nameLabel: 'Unit name',
                    namePlaceholder: 'Carton',
                    codeLabel: 'GST unit code',
                    codePlaceholder: 'CTN',
                    codeHint: 'NOS, KGS, MTR… leave blank to use OTH.',
                    existingNames: unitNames,
                    onCreate: ({ name, code }) => {
                      const uqc = code.trim().toUpperCase() || 'OTH';
                      if (!isKnownUqc(uqc)) {
                        return { error: `“${uqc}” is not a GST unit code.` };
                      }
                      dispatch({
                        type: 'unit/save',
                        clientId: client.id,
                        unit: { id: uid('unit'), name, uqc, decimals: 0 },
                        actor: workingAs?.name || client.ownerName,
                      });
                      setQuickStock({ ...quickStock, unit: name });
                      return { value: name };
                    },
                  }}
                />
              </Field>
              <Field label="GST rate" htmlFor="quick-stock-gst">
                <Select
                  id="quick-stock-gst"
                  value={quickStock.gstRate}
                  onChange={(event) =>
                    setQuickStock({ ...quickStock, gstRate: event.target.value })
                  }
                  className="font-mono text-xs"
                >
                  {GST_RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}%
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Selling rate ₹" htmlFor="quick-stock-rate">
                <Input
                  id="quick-stock-rate"
                  inputMode="decimal"
                  value={quickStock.rate}
                  onChange={(event) =>
                    setQuickStock({
                      ...quickStock,
                      rate: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="0.00"
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(posted)}
        onClose={() => setPosted(null)}
        title={posted ? `${posted.number} ${posted.posting === false ? 'saved' : 'posted'}` : 'Voucher'}
        description={
          posted
            ? `${VOUCHER_META[posted.type].label} · ${posted.partyName} · ${formatINRDecimal(posted.total)}`
            : undefined
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={startNew}>
              New voucher
            </Button>
            <a
              href={documentKind ? '#/erp/orders' : '#/erp/daybook'}
              className={buttonClasses({ size: 'sm' })}
              onClick={() => setPosted(null)}
            >
              {documentKind ? 'View orders' : 'View day book'}
            </a>
          </>
        }
      >
        {posted ? (
          <div className="space-y-3">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {posted.posting === false
                ? 'The document is in the register and ready to convert into a tax invoice.'
                : 'Balanced ledger entries are in the day book. Print the voucher or send it on WhatsApp as a PDF.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPrintTarget(posted);
                  setPosted(null);
                }}
              >
                <Printer className="size-3.5" />
                Print
              </Button>
              <a
                href={mailtoLink({
                  subject: `${VOUCHER_META[posted.type].label} ${posted.number}`,
                  body: shareText,
                })}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                <Mail className="size-3.5" />
                Email
              </a>
              <Button variant="secondary" size="sm" onClick={sendWhatsApp} disabled={sharingPdf}>
                {sharingPdf ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <MessageCircle className="size-3.5" />
                )}
                {sharingPdf ? 'Preparing PDF…' : 'WhatsApp · PDF'}
              </Button>
              <Button variant="ghost" size="sm" onClick={copyShare}>
                <Copy className="size-3.5" />
                Copy message
              </Button>
            </div>
            <p className="rounded-sm border border-border bg-muted/40 px-3 py-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
              {shareText}
            </p>
          </div>
        ) : null}
      </Dialog>

      <VoucherPrintDialog
        open={Boolean(printTarget)}
        onClose={() => setPrintTarget(null)}
        client={client}
        dataset={dataset}
        voucher={printTarget}
      />
    </div>
  );
}
