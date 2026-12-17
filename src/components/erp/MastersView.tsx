import { AlertTriangle, BookOpen, Package, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { CreatableSelect } from '@/components/ui/CreatableSelect';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type {
  AttributeDimension,
  LedgerAccount,
  LedgerGroup,
  StockItem,
  UnitOfMeasure,
} from '@/types/erp';
import { cn } from '@/lib/cn';
import {
  ERP_FILTER_EVENT,
  LEDGER_GROUPS,
  LEDGER_GROUP_LABEL,
  MASTER_ACTION_EVENT,
  MASTER_ACTION_KEY,
  VOUCHER_META,
  type MasterAction,
} from '@/lib/constants';
import { formatINR, formatINRDecimal, round2, toNumber } from '@/lib/money';
import { uid } from '@/lib/id';
import { accountBalances } from '@/lib/accounts';
import { lowStockCount, stockSummary } from '@/lib/inventory';
import {
  GST_UNIT_CODES,
  attributeSummary,
  attributeValueFor,
  dimensionErrors,
  filterByAttributes,
  isKnownUqc,
  toBase,
  unitErrors,
  unitNameOptions,
  unitUsage,
  uqcFor,
  uqcLabel,
} from '@/lib/units';
import { customGroup, ledgerGroupChoices, masterListsOf } from '@/lib/masterLists';
import { gstCategoryOf } from '@/lib/itemMaster';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

type TabId = 'accounts' | 'stock' | 'units' | 'attributes';

interface AccountDraft {
  id?: string;
  name: string;
  group: LedgerGroup;
  subGroup: string;
  openingBalance: string;
  openingType: 'dr' | 'cr';
  gstin: string;
  phone: string;
  address: string;
}

const EMPTY_ACCOUNT: AccountDraft = {
  name: '',
  group: 'debtor',
  subGroup: '',
  openingBalance: '',
  openingType: 'dr',
  gstin: '',
  phone: '',
  address: '',
};

interface StockDraft {
  id?: string;
  name: string;
  sku: string;
  description: string;
  gstCategory: 'HSN' | 'SAC';
  hsn: string;
  unit: string;
  gstRate: string;
  openingQty: string;
  openingRate: string;
  reorderLevel: string;
  godown: string;
  batchTracking: boolean;
  serialTracking: boolean;
  /** P-158 — the unit the supplier quotes in, and how many stock units one of them holds. */
  orderUnit: string;
  orderFactor: string;
  /** P-166 — one answer per attribute group, blank meaning "not set". */
  attributes: Record<string, string>;
}

const EMPTY_STOCK: StockDraft = {
  name: '',
  sku: '',
  description: '',
  gstCategory: 'HSN',
  hsn: '',
  unit: 'Nos',
  gstRate: '18',
  openingQty: '',
  openingRate: '',
  reorderLevel: '',
  godown: 'Main godown',
  batchTracking: false,
  serialTracking: false,
  orderUnit: '',
  orderFactor: '',
  attributes: {},
};

/**
 * UI-272 — the unit master draft. `decimals` and `factor` are strings because they are typed
 * into a box, and an empty conversion pair means "this is a simple unit".
 */
interface UnitDraft {
  id?: string;
  name: string;
  formalName: string;
  uqc: string;
  decimals: string;
  baseUnit: string;
  factor: string;
}

const EMPTY_UNIT: UnitDraft = {
  name: '',
  formalName: '',
  uqc: 'NOS',
  decimals: '0',
  baseUnit: '',
  factor: '',
};

/** P-166 — a group and the values its pick list offers, typed as one comma-separated line. */
interface DimensionDraft {
  id?: string;
  name: string;
  values: string;
}

const EMPTY_DIMENSION: DimensionDraft = { name: '', values: '' };

/**
 * The unit dialog's draft as it would be saved. The conversion preview resolves this against
 * the master it is being written into, so what the operator sees is the chain the books will
 * use — a Carton that converts to Box, which converts to Nos, reads 72 at base, not 6.
 */
function draftUnit(draft: UnitDraft): UnitOfMeasure {
  return {
    id: draft.id ?? 'unit-draft',
    name: draft.name.trim() || 'unit',
    formalName: draft.formalName.trim() || undefined,
    uqc: draft.uqc.trim().toUpperCase() || 'NOS',
    decimals: Math.round(toNumber(draft.decimals)),
    baseUnit: draft.baseUnit.trim() || undefined,
    factor: toNumber(draft.factor),
  };
}

export function MastersView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  // P-210 — masters belong to the accountant, not to whoever is typing vouchers.
  const { operator: workingAs, can } = useOperator();
  const mayManageMasters = can('masters.manage');

  const refused = (): boolean => {
    if (mayManageMasters) return false;
    toast(
      `${workingAs?.name ?? 'This operator'} may not change masters — the owner grants Masters & stock under Security control (Alt+O).`,
      'error',
    );
    return true;
  };

  const [tab, setTab] = useState<TabId>('accounts');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const [masterAction, setMasterAction] = useState<MasterAction | null>(null);
  const [actionQuery, setActionQuery] = useState('');

  const [accountDraft, setAccountDraft] = useState<AccountDraft | null>(null);
  const [accountError, setAccountError] = useState('');
  const [stockDraft, setStockDraft] = useState<StockDraft | null>(null);
  const [stockError, setStockError] = useState('');
  const [deleteAccount, setDeleteAccount] = useState<LedgerAccount | null>(null);
  const [deleteItem, setDeleteItem] = useState<StockItem | null>(null);
  const [movementItem, setMovementItem] = useState<StockItem | null>(null);

  // UI-272 / UI-209 — the two new masters keep their own draft and error, exactly as ledgers
  // and items do, so a half-typed unit never lands in the chart.
  const [unitDraft, setUnitDraft] = useState<UnitDraft | null>(null);
  const [unitError, setUnitError] = useState('');
  const [deleteUnit, setDeleteUnit] = useState<UnitOfMeasure | null>(null);
  const [dimensionDraft, setDimensionDraft] = useState<DimensionDraft | null>(null);
  const [dimensionError, setDimensionError] = useState('');
  const [deleteDimension, setDeleteDimension] = useState<AttributeDimension | null>(null);
  /** P-166 — chosen values of each group, applied to the item grid as a filter. */
  const [attributeFilter, setAttributeFilter] = useState<Record<string, string>>({});

  const balances = useMemo(() => accountBalances(dataset, { to: today }), [dataset, today]);
  const stockRows = useMemo(() => stockSummary(dataset, today), [dataset, today]);
  const lowStock = lowStockCount(dataset);
  const godownNames = useMemo(
    () =>
      Array.from(
        new Set(['Main godown', ...dataset.godowns.map((godown) => godown.name)]),
      ),
    [dataset.godowns],
  );
  /**
   * P-025 — the item form used to offer seven hard-coded words. It now offers whatever this
   * company's master holds, with the old list kept as a floor so a firm that deleted every
   * unit can still save an item.
   */
  const unitNames = useMemo(() => unitNameOptions(dataset.units), [dataset.units]);
  const lists = useMemo(() => masterListsOf(dataset), [dataset]);
  const groupChoices = useMemo(
    () =>
      ledgerGroupChoices(
        lists,
        LEDGER_GROUPS.map((group) => ({ value: group, label: LEDGER_GROUP_LABEL[group] })),
      ),
    [lists],
  );

  const needle = query.trim().toLowerCase();
  const accountRows = balances.filter(
    (row) =>
      !needle ||
      row.name.toLowerCase().includes(needle) ||
      LEDGER_GROUP_LABEL[row.group].toLowerCase().includes(needle),
  );
  // P-166 — an attribute choice narrows the item list the same way the search box does, and an
  // item with no answer for a chosen group simply drops out of that view.
  const attributeHits = useMemo(
    () =>
      new Set(
        filterByAttributes(
          stockRows.map((row) => row.item),
          dataset.attributes,
          attributeFilter,
        ).map((item) => item.id),
      ),
    [stockRows, dataset.attributes, attributeFilter],
  );
  const filteredStock = stockRows.filter(
    (row) =>
      attributeHits.has(row.item.id) &&
      (!needle ||
        row.item.name.toLowerCase().includes(needle) ||
        row.item.sku.toLowerCase().includes(needle) ||
        row.item.hsn.includes(needle)),
  );

  const openAccount = (account?: LedgerAccount) => {
    setAccountError('');
    setAccountDraft(
      account
        ? {
            id: account.id,
            name: account.name,
            group: account.group,
            subGroup: account.subGroup ?? '',
            openingBalance: account.openingBalance ? String(account.openingBalance) : '',
            openingType: account.openingType,
            gstin: account.gstin ?? '',
            phone: account.phone ?? '',
            address: account.address ?? '',
          }
        : { ...EMPTY_ACCOUNT },
    );
  };

  const saveAccount = () => {
    if (!accountDraft) return;
    if (refused()) return;
    const name = accountDraft.name.trim();
    if (!name) {
      setAccountError('Ledger name is required.');
      return;
    }
    const duplicate = dataset.accounts.some(
      (account) =>
        account.id !== accountDraft.id &&
        account.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (duplicate) {
      setAccountError('A ledger with this name already exists.');
      return;
    }
    const existing = dataset.accounts.find((account) => account.id === accountDraft.id);
    const account: LedgerAccount = {
      id: accountDraft.id ?? uid('acc'),
      name,
      group: accountDraft.group,
      subGroup: accountDraft.subGroup.trim() || undefined,
      openingBalance: round2(Math.abs(toNumber(accountDraft.openingBalance))),
      openingType: accountDraft.openingType,
      gstin: accountDraft.gstin.trim().toUpperCase() || undefined,
      phone: accountDraft.phone.trim() || undefined,
      address: accountDraft.address.trim() || undefined,
      isSystem: existing?.isSystem,
    };
    dispatch(
      accountDraft.id
        ? { type: 'account/update', clientId: client.id, account }
        : { type: 'account/create', clientId: client.id, account },
    );
    toast(
      accountDraft.id ? `${account.name} updated` : `${account.name} added to the chart of accounts`,
      'success',
    );
    setAccountDraft(null);
  };

  const openStock = (item?: StockItem) => {
    setStockError('');
    setStockDraft(
      item
        ? {
            id: item.id,
            name: item.name,
            sku: item.sku,
            description: item.description ?? '',
            gstCategory: gstCategoryOf(item),
            hsn: item.hsn,
            unit: item.unit,
            gstRate: String(item.gstRate),
            openingQty: String(item.openingQty),
            openingRate: String(item.openingRate),
            reorderLevel: String(item.reorderLevel),
            godown: item.godown,
            batchTracking: item.batchTracking ?? false,
            serialTracking: item.serialTracking ?? false,
            orderUnit: item.orderUnit ?? '',
            orderFactor: item.orderFactor ? String(item.orderFactor) : '',
            attributes: { ...(item.attributes ?? {}) },
          }
        : { ...EMPTY_STOCK, unit: unitNames[0] ?? 'Nos', attributes: {} },
    );
  };

  const applyMasterAction = (action: MasterAction) => {
    setTab('accounts');
    setActionQuery('');
    if (action === 'create') {
      openAccount();
      return;
    }
    setMasterAction(action);
  };

  useEffect(() => {
    const stored = window.sessionStorage.getItem(MASTER_ACTION_KEY);
    if (!stored) return;
    window.sessionStorage.removeItem(MASTER_ACTION_KEY);
    if (stored === 'create' || stored === 'alter' || stored === 'delete') {
      applyMasterAction(stored);
    }
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<MasterAction>).detail;
      if (detail) applyMasterAction(detail);
    };
    window.addEventListener(MASTER_ACTION_EVENT, handler);
    return () => window.removeEventListener(MASTER_ACTION_EVENT, handler);
  }, []);

  useEffect(() => {
    const focusFilter = () => searchRef.current?.focus();
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    return () => window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
  }, []);

  const saveStock = () => {
    if (!stockDraft) return;
    if (refused()) return;
    const name = stockDraft.name.trim();
    if (!name) {
      setStockError('Item name is required.');
      return;
    }
    const duplicate = dataset.stockItems.some(
      (item) =>
        item.id !== stockDraft.id && item.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (duplicate) {
      setStockError('A stock item with this name already exists.');
      return;
    }
    // P-158 — an order unit without a conversion is a unit nobody can price, so it is refused
    // here rather than quietly saved as "1 of theirs = 0 of ours".
    const orderUnit = stockDraft.orderUnit.trim();
    const orderFactor = toNumber(stockDraft.orderFactor);
    if (orderUnit && !(orderFactor > 0)) {
      setStockError(`“${orderUnit}” needs how many ${stockDraft.unit} one of them holds.`);
      return;
    }
    const answers = Object.fromEntries(
      Object.entries(stockDraft.attributes).filter(([, value]) => value.trim()),
    );
    const item: StockItem = {
      id: stockDraft.id ?? uid('item'),
      name,
      sku: stockDraft.sku.trim().toUpperCase() || name.slice(0, 6).toUpperCase(),
      description: stockDraft.description.trim() || undefined,
      gstCategory: stockDraft.gstCategory,
      hsn: stockDraft.hsn.trim() || '0000',
      unit: stockDraft.unit,
      gstRate: toNumber(stockDraft.gstRate),
      openingQty: round2(Math.max(0, toNumber(stockDraft.openingQty))),
      openingRate: round2(Math.max(0, toNumber(stockDraft.openingRate))),
      reorderLevel: round2(Math.max(0, toNumber(stockDraft.reorderLevel))),
      godown: stockDraft.godown.trim() || 'Main godown',
      batchTracking: stockDraft.batchTracking || undefined,
      serialTracking: stockDraft.serialTracking || undefined,
      orderUnit: orderUnit || undefined,
      orderFactor: orderUnit ? orderFactor : undefined,
      attributes: Object.keys(answers).length ? answers : undefined,
    };
    dispatch(
      stockDraft.id
        ? { type: 'stock/update', clientId: client.id, item }
        : { type: 'stock/create', clientId: client.id, item },
    );
    toast(stockDraft.id ? `${item.name} updated` : `${item.name} added to inventory`, 'success');
    setStockDraft(null);
  };

  const confirmDeleteAccount = () => {
    if (!deleteAccount) return;
    if (refused()) return;
    dispatch({ type: 'account/delete', clientId: client.id, accountId: deleteAccount.id });
    toast(`${deleteAccount.name} removed`, 'success');
    setDeleteAccount(null);
  };

  const confirmDeleteItem = () => {
    if (!deleteItem) return;
    if (refused()) return;
    dispatch({ type: 'stock/delete', clientId: client.id, itemId: deleteItem.id });
    toast(`${deleteItem.name} removed`, 'success');
    setDeleteItem(null);
  };

  const movementRow = movementItem
    ? stockRows.find((row) => row.item.id === movementItem.id) ?? null
    : null;

  /* --------------------------------------------------- UI-272 the unit master (P-025) */

  const openUnit = (unit?: UnitOfMeasure) => {
    setUnitError('');
    setUnitDraft(
      unit
        ? {
            id: unit.id,
            name: unit.name,
            formalName: unit.formalName ?? '',
            uqc: unit.uqc,
            decimals: String(unit.decimals ?? 0),
            baseUnit: unit.baseUnit ?? '',
            factor: unit.factor ? String(unit.factor) : '',
          }
        : { ...EMPTY_UNIT },
    );
  };

  const saveUnit = () => {
    if (!unitDraft) return;
    if (refused()) return;
    const draft: UnitOfMeasure = {
      id: unitDraft.id ?? uid('unit'),
      name: unitDraft.name.trim(),
      formalName: unitDraft.formalName.trim() || undefined,
      uqc: unitDraft.uqc.trim().toUpperCase(),
      decimals: Math.round(toNumber(unitDraft.decimals)),
      baseUnit: unitDraft.baseUnit.trim() || undefined,
      factor: toNumber(unitDraft.factor),
    };
    const errors = unitErrors(draft, dataset.units, unitDraft.id);
    if (errors.length) {
      setUnitError(errors[0]);
      return;
    }
    dispatch({
      type: 'unit/save',
      clientId: client.id,
      actor: workingAs?.name,
      unit: {
        ...draft,
        baseUnit: draft.baseUnit,
        factor: draft.baseUnit ? draft.factor : undefined,
      },
    });
    toast(unitDraft.id ? `${draft.name} updated` : `${draft.name} added to the unit master`, 'success');
    setUnitDraft(null);
  };

  const confirmDeleteUnit = () => {
    if (!deleteUnit) return;
    if (refused()) return;
    const used = unitUsage(dataset.stockItems, dataset.vouchers, deleteUnit.name);
    if (used.items || used.vouchers) {
      // The reducer refuses this too; saying so here is what turns a dead button into an answer.
      toast(
        `${deleteUnit.name} is still used by ${used.items} item master${
          used.items === 1 ? '' : 's'
        } and ${used.vouchers} voucher${used.vouchers === 1 ? '' : 's'} — change them first.`,
        'error',
      );
      setDeleteUnit(null);
      return;
    }
    dispatch({ type: 'unit/delete', clientId: client.id, unitId: deleteUnit.id, actor: workingAs?.name });
    toast(`${deleteUnit.name} removed`, 'success');
    setDeleteUnit(null);
  };

  /* -------------------------------------------------- UI-209 attribute groups (P-166) */

  const openDimension = (dimension?: AttributeDimension) => {
    setDimensionError('');
    setDimensionDraft(
      dimension
        ? { id: dimension.id, name: dimension.name, values: dimension.values.join(', ') }
        : { ...EMPTY_DIMENSION },
    );
  };

  const saveDimension = () => {
    if (!dimensionDraft) return;
    if (refused()) return;
    const values = dimensionDraft.values
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const draft: AttributeDimension = {
      id: dimensionDraft.id ?? uid('att'),
      name: dimensionDraft.name.trim(),
      values,
    };
    const errors = dimensionErrors(draft, dataset.attributes, dimensionDraft.id);
    if (errors.length) {
      setDimensionError(errors[0]);
      return;
    }
    dispatch({
      type: 'attribute/save',
      clientId: client.id,
      actor: workingAs?.name,
      dimension: draft,
    });
    toast(
      dimensionDraft.id
        ? `${draft.name} updated`
        : `${draft.name} added with ${values.length} value${values.length === 1 ? '' : 's'}`,
      'success',
    );
    setDimensionDraft(null);
  };

  const confirmDeleteDimension = () => {
    if (!deleteDimension) return;
    if (refused()) return;
    const onItems = dataset.stockItems.filter((item) =>
      Object.keys(item.attributes ?? {}).some(
        (key) => key.trim().toLowerCase() === deleteDimension.name.trim().toLowerCase(),
      ),
    ).length;
    dispatch({
      type: 'attribute/delete',
      clientId: client.id,
      dimensionId: deleteDimension.id,
      actor: workingAs?.name,
    });
    toast(
      onItems
        ? `${deleteDimension.name} removed — ${onItems} item${onItems === 1 ? '' : 's'} lost that answer`
        : `${deleteDimension.name} removed`,
      'success',
    );
    setAttributeFilter((current) => {
      const next = { ...current };
      delete next[deleteDimension.name];
      return next;
    });
    setDeleteDimension(null);
  };

  const actionNeedle = actionQuery.trim().toLowerCase();
  const actionAccounts = dataset.accounts.filter(
    (account) =>
      !actionNeedle ||
      account.name.toLowerCase().includes(actionNeedle) ||
      LEDGER_GROUP_LABEL[account.group].toLowerCase().includes(actionNeedle),
  );

  // The same search box serves all four tabs, so each one filters itself.
  const unitRows = dataset.units.filter(
    (unit) =>
      !needle ||
      unit.name.toLowerCase().includes(needle) ||
      unit.uqc.toLowerCase().includes(needle) ||
      (unit.formalName ?? '').toLowerCase().includes(needle),
  );
  const dimensionRows = dataset.attributes.filter(
    (dimension) =>
      !needle ||
      dimension.name.toLowerCase().includes(needle) ||
      dimension.values.some((value) => value.toLowerCase().includes(needle)),
  );
  /** A unit row shows what deleting it would break, so the refusal never looks arbitrary. */
  const usageOf = (name: string) => unitUsage(dataset.stockItems, dataset.vouchers, name);
  const unitPreview = unitDraft ? draftUnit(unitDraft) : null;
  const unitChain = unitPreview
    ? toBase(
        unitPreview.name,
        1,
        dataset.units.map((row) => (row.id === unitPreview.id ? unitPreview : row)),
      )
    : 1;

  const createLabel: Record<TabId, string> = {
    accounts: 'New ledger',
    stock: 'New stock item',
    units: 'New unit',
    attributes: 'New attribute group',
  };
  const createNow = () => {
    if (tab === 'accounts') openAccount();
    else if (tab === 'stock') openStock();
    else if (tab === 'units') openUnit();
    else openDimension();
  };
  const searchLabel: Record<TabId, string> = {
    accounts: 'Search ledgers or groups',
    stock: 'Search item, SKU or HSN',
    units: 'Search unit or GST code',
    attributes: 'Search group or value',
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Masters
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {dataset.accounts.length} ledgers · {dataset.stockItems.length} stock items ·{' '}
              {dataset.units.length} units · {dataset.attributes.length} attribute groups ·{' '}
              <span className={cn(lowStock > 0 && 'text-brand-red')}>
                {lowStock} below reorder
              </span>
              {!mayManageMasters
                ? ` · ${workingAs?.name ?? 'this operator'} may read masters only`
                : ''}
            </p>
          </div>
          <Button
            size="sm"
            onClick={createNow}
            title={mayManageMasters ? undefined : 'Needs the Masters & stock right (Alt+O)'}
          >
            <Plus className="size-3.5" />
            {createLabel[tab]}
          </Button>
        </div>
        <Tabs
          ariaLabel="Master type"
          value={tab}
          onChange={(value) => setTab(value as TabId)}
          items={[
            { id: 'accounts', label: 'Chart of accounts', count: dataset.accounts.length },
            { id: 'stock', label: 'Inventory & stock items', count: dataset.stockItems.length },
            // UI-272 / UI-209 — Alt+G opens the unit master, and Additional Item Details is the
            // screen Tally uses for brand, size and colour.
            { id: 'units', label: 'Units of measure', count: dataset.units.length },
            { id: 'attributes', label: 'Item attributes', count: dataset.attributes.length },
          ]}
          className="px-4"
        />
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchLabel[tab]}
              aria-label="Search masters"
              className="pl-9"
            />
          </div>
          {/* P-166 — the pick-list filter: choose a value in each group and the item grid keeps
              only the rows that answer that way. */}
          {tab === 'stock' && dataset.attributes.length ? (
            <div className="flex flex-wrap items-center gap-2">
              {dataset.attributes.map((dimension) => (
                <Select
                  key={dimension.id}
                  id={`filter-${dimension.id}`}
                  aria-label={`Filter by ${dimension.name}`}
                  value={attributeFilter[dimension.name] ?? ''}
                  onChange={(event) =>
                    setAttributeFilter((current) => ({
                      ...current,
                      [dimension.name]: event.target.value,
                    }))
                  }
                  className="h-9 w-auto text-xs"
                >
                  <option value="">{dimension.name}: all</option>
                  {dimension.values.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              ))}
              {Object.values(attributeFilter).some((value) => value) ? (
                <button
                  type="button"
                  onClick={() => setAttributeFilter({})}
                  className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground hover:text-foreground"
                >
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
          <p className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            {tab === 'accounts'
              ? `${accountRows.length} ledgers`
              : tab === 'stock'
                ? `${filteredStock.length} items · closing stock ${formatINR(
                    round2(filteredStock.reduce((sum, row) => sum + row.closingValue, 0)),
                  )}`
                : tab === 'units'
                  ? `${unitRows.length} units`
                  : `${dimensionRows.length} groups`}
          </p>
        </div>
      </section>

      {tab === 'units' ? (
        <Table minWidth={820}>
          <THead>
            <tr>
              <Th>Unit</Th>
              <Th>GST UQC</Th>
              <Th align="right">Decimals</Th>
              <Th>Converts to</Th>
              <Th align="right">On item masters</Th>
              <Th align="right">On vouchers</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {unitRows.length === 0 ? (
              <tr>
                <Td className="py-8 text-center text-sm text-muted-foreground">
                  No unit matches this search.
                </Td>
              </tr>
            ) : (
              unitRows.map((unit) => {
                const used = usageOf(unit.name);
                return (
                  <Tr key={unit.id}>
                    <Td>
                      <p className="text-sm">{unit.name}</p>
                      {unit.formalName ? (
                        <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                          {unit.formalName}
                        </p>
                      ) : null}
                    </Td>
                    <Td mono>
                      {unit.uqc}
                      <span className="ml-1 text-[10px] text-muted-foreground">
                        {uqcLabel(unit.uqc)}
                      </span>
                    </Td>
                    <Td align="right" mono>
                      {unit.decimals}
                    </Td>
                    <Td mono>
                      {unit.baseUnit && unit.factor ? (
                        <>
                          1 {unit.name} = {unit.factor} {unit.baseUnit}
                          <span className="ml-1 text-[10px] text-muted-foreground">
                            ({toBase(unit.name, 1, dataset.units)} at base)
                          </span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">base unit</span>
                      )}
                    </Td>
                    <Td align="right" mono>
                      {used.items || ''}
                    </Td>
                    <Td align="right" mono>
                      {used.vouchers || ''}
                    </Td>
                    <Td align="right">
                      <span className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Edit ${unit.name}`}
                          onClick={() => openUnit(unit)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${unit.name}`}
                          onClick={() => setDeleteUnit(unit)}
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
      ) : tab === 'accounts' ? (
        <Table minWidth={860}>
          <THead>
            <tr>
              <Th>Ledger</Th>
              <Th>Group</Th>
              <Th align="right">Opening</Th>
              <Th align="right">Debit</Th>
              <Th align="right">Credit</Th>
              <Th align="right">Closing</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {accountRows.length === 0 ? (
              <tr>
                <Td className="py-8 text-center text-sm text-muted-foreground">
                  No ledgers match this search.
                </Td>
              </tr>
            ) : (
              accountRows.map((row) => {
                const master = dataset.accounts.find(
                  (account) => account.name.trim().toLowerCase() === row.name.toLowerCase(),
                );
                return (
                  <Tr key={row.key}>
                    <Td>
                      <p className="text-sm">{row.name}</p>
                      <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                        {row.isSystem ? 'System ledger' : master?.gstin || 'Ledger master'}
                      </p>
                    </Td>
                    <Td>
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {LEDGER_GROUP_LABEL[row.group]}
                      </span>
                    </Td>
                    <Td align="right" mono>
                      {balanceLabel(row.opening)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.debit)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.credit)}
                    </Td>
                    <Td align="right" mono>
                      {balanceLabel(row.net)}
                    </Td>
                    <Td align="right">
                      {master ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Edit ${row.name}`}
                            onClick={() => openAccount(master)}
                            className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${row.name}`}
                            disabled={master.isSystem}
                            title={master.isSystem ? 'System ledgers cannot be deleted' : 'Delete ledger'}
                            onClick={() => setDeleteAccount(master)}
                            className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red disabled:pointer-events-none disabled:opacity-30"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </span>
                      ) : (
                        <span className="font-mono text-[9px] uppercase text-muted-foreground">
                          From vouchers
                        </span>
                      )}
                    </Td>
                  </Tr>
                );
              })
            )}
          </tbody>
        </Table>
      ) : tab === 'attributes' ? (
        <Table minWidth={780}>
          <THead>
            <tr>
              <Th>Attribute group</Th>
              <Th>Values on the pick list</Th>
              <Th align="right">Items answered</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {dimensionRows.length === 0 ? (
              <tr>
                <Td className="py-8 text-center text-sm text-muted-foreground">
                  No attribute groups yet. Add Brand, Size or Colour and the item master offers
                  them as a pick list.
                </Td>
              </tr>
            ) : (
              dimensionRows.map((dimension) => {
                const answered = dataset.stockItems.filter((item) =>
                  attributeValueFor(item, dimension),
                ).length;
                return (
                  <Tr key={dimension.id}>
                    <Td>
                      <p className="text-sm">{dimension.name}</p>
                      <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                        {dimension.values.length} value{dimension.values.length === 1 ? '' : 's'}
                      </p>
                    </Td>
                    <Td>
                      <span className="flex flex-wrap gap-1">
                        {dimension.values.map((value) => (
                          <span
                            key={value}
                            className="rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            {value}
                          </span>
                        ))}
                      </span>
                    </Td>
                    <Td align="right" mono>
                      {answered} / {dataset.stockItems.length}
                    </Td>
                    <Td align="right">
                      <span className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Edit ${dimension.name}`}
                          onClick={() => openDimension(dimension)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${dimension.name}`}
                          onClick={() => setDeleteDimension(dimension)}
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
      ) : (
        <Table minWidth={980}>
          <THead>
            <tr>
              <Th>Stock item</Th>
              <Th>HSN / GST</Th>
              <Th>Godown</Th>
              <Th align="right">Opening</Th>
              <Th align="right">Inward</Th>
              <Th align="right">Outward</Th>
              <Th align="right">Closing</Th>
              <Th align="right">Value</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {filteredStock.length === 0 ? (
              <tr>
                <Td className="py-8 text-center text-sm text-muted-foreground">
                  No stock items yet. Create one to start entering item-wise vouchers.
                </Td>
              </tr>
            ) : (
              filteredStock.map((row) => (
                <Tr key={row.item.id}>
                  <Td>
                    <button
                      type="button"
                      onClick={() => setMovementItem(row.item)}
                      className="text-left text-sm hover:text-primary hover:underline"
                    >
                      {row.item.name}
                    </button>
                    <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                      {row.item.sku} · {row.item.unit}
                      {/* P-158 — the unit the supplier is quoted in, next to the one the shelf counts. */}
                      {row.item.orderUnit
                        ? ` · ${row.item.orderFactor || 1} ${row.item.unit}/${row.item.orderUnit}`
                        : ''}
                      {row.lowStock ? (
                        <span className="ml-1.5 inline-flex items-center gap-1 text-brand-red">
                          <AlertTriangle className="size-2.5" />
                          Reorder
                        </span>
                      ) : null}
                    </p>
                    {attributeSummary(row.item, dataset.attributes) ? (
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        {attributeSummary(row.item, dataset.attributes)}
                      </p>
                    ) : null}
                  </Td>
                  <Td mono>
                    {row.item.hsn} · {row.item.gstRate}%
                  </Td>
                  <Td>{row.item.godown}</Td>
                  <Td align="right" mono>
                    {row.openingQty} {row.item.unit}
                  </Td>
                  <Td align="right" mono>
                    {row.inQty}
                  </Td>
                  <Td align="right" mono>
                    {row.outQty}
                  </Td>
                  <Td align="right" mono>
                    <span className={cn(row.lowStock && 'text-brand-red')}>
                      {row.closingQty} {row.item.unit}
                    </span>
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.closingValue)}
                  </Td>
                  <Td align="right">
                    <span className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Edit ${row.item.name}`}
                        onClick={() => openStock(row.item)}
                        className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${row.item.name}`}
                        onClick={() => setDeleteItem(row.item)}
                        className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </span>
                  </Td>
                </Tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr className="bg-muted/50">
              <Td className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {filteredStock.length} items · moving average
              </Td>
              <Td />
              <Td />
              <Td align="right" mono>
                {formatINR(round2(filteredStock.reduce((sum, row) => sum + row.openingValue, 0)))}
              </Td>
              <Td />
              <Td />
              <Td />
              <Td align="right" mono className="font-medium">
                {formatINR(round2(filteredStock.reduce((sum, row) => sum + row.closingValue, 0)))}
              </Td>
              <Td />
            </tr>
          </tfoot>
        </Table>
      )}

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Masters are demo records stored locally · system ledgers feed voucher posting
      </p>

      <Dialog
        open={Boolean(accountDraft)}
        onClose={() => setAccountDraft(null)}
        title={accountDraft?.id ? 'Alter ledger' : 'Create ledger'}
        description="Tally-style ledger master with opening balance and GST details."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setAccountDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveAccount}>
              {accountDraft?.id ? 'Save changes' : 'Create ledger'}
            </Button>
          </>
        }
      >
        {accountDraft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Ledger name" htmlFor="account-name" error={accountError}>
                <Input
                  data-autofocus
                  id="account-name"
                  value={accountDraft.name}
                  onChange={(event) =>
                    setAccountDraft({ ...accountDraft, name: event.target.value })
                  }
                  placeholder="Mehta Garments"
                />
              </Field>
              <Field label="Under group" htmlFor="account-group">
                <CreatableSelect
                  id="account-group"
                  value={
                    accountDraft.subGroup
                      ? (() => {
                          const saved = lists.ledgerGroups.find(
                            (group) => group.name === accountDraft.subGroup,
                          );
                          return saved ? `custom:${saved.id}` : accountDraft.group;
                        })()
                      : accountDraft.group
                  }
                  onChange={(value) => {
                    if (value.startsWith('custom:')) {
                      const found = customGroup(lists, value);
                      if (!found) return;
                      setAccountDraft({
                        ...accountDraft,
                        group: found.base,
                        subGroup: found.name,
                      });
                      return;
                    }
                    setAccountDraft({
                      ...accountDraft,
                      group: value as LedgerGroup,
                      subGroup: '',
                    });
                  }}
                  options={groupChoices}
                  createLabel="+ Create new group…"
                  create={{
                    title: 'Create ledger group',
                    nameLabel: 'Group name',
                    baseLabel: 'Under group',
                    baseOptions: LEDGER_GROUPS.map((group) => ({
                      value: group,
                      label: LEDGER_GROUP_LABEL[group],
                    })),
                    baseDefault: accountDraft.group,
                    existingNames: [
                      ...LEDGER_GROUPS.map((group) => LEDGER_GROUP_LABEL[group]),
                      ...lists.ledgerGroups.map((group) => group.name),
                    ],
                    onCreate: ({ name, base }) => {
                      const id = uid('grp');
                      dispatch({
                        type: 'master/add',
                        clientId: client.id,
                        kind: 'ledgerGroup',
                        name,
                        base: base as LedgerGroup,
                        id,
                        actor: workingAs?.name || client.ownerName,
                      });
                      setAccountDraft({
                        ...accountDraft,
                        group: base as LedgerGroup,
                        subGroup: name,
                      });
                      return { value: `custom:${id}` };
                    },
                  }}
                />
              </Field>
              <Field label="Opening balance ₹" htmlFor="account-opening">
                <Input
                  id="account-opening"
                  inputMode="decimal"
                  value={accountDraft.openingBalance}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      openingBalance: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="0.00"
                  className="font-mono tabular-nums"
                />
              </Field>
              <Field label="Balance type" htmlFor="account-opening-type">
                <Select
                  id="account-opening-type"
                  value={accountDraft.openingType}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      openingType: event.target.value as 'dr' | 'cr',
                    })
                  }
                >
                  <option value="dr">Debit (Dr)</option>
                  <option value="cr">Credit (Cr)</option>
                </Select>
              </Field>
              <Field label="GSTIN (optional)" htmlFor="account-gstin">
                <Input
                  id="account-gstin"
                  value={accountDraft.gstin}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      gstin: event.target.value.toUpperCase().slice(0, 15),
                    })
                  }
                  placeholder="27AABCM1234K1Z5"
                  className="font-mono text-xs uppercase"
                />
              </Field>
              <Field label="Phone (optional)" htmlFor="account-phone">
                <Input
                  id="account-phone"
                  value={accountDraft.phone}
                  onChange={(event) =>
                    setAccountDraft({ ...accountDraft, phone: event.target.value })
                  }
                  placeholder="+91 98200 00000"
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="Address (optional)" htmlFor="account-address" className="sm:col-span-2">
                <Input
                  id="account-address"
                  value={accountDraft.address}
                  onChange={(event) =>
                    setAccountDraft({ ...accountDraft, address: event.target.value })
                  }
                  placeholder="Shop 4, Laxmi Road, Pune"
                />
              </Field>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Opening balances roll into the trial balance even before the first voucher. For
              debtors and creditors use Dr and Cr respectively.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(stockDraft)}
        onClose={() => setStockDraft(null)}
        title={stockDraft?.id ? 'Alter stock item' : 'Create stock item'}
        description="Item master with HSN, GST rate, opening quantity and reorder level."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setStockDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveStock}>
              {stockDraft?.id ? 'Save changes' : 'Create item'}
            </Button>
          </>
        }
      >
        {stockDraft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Item name" htmlFor="stock-name" error={stockError}>
                <Input
                  data-autofocus
                  id="stock-name"
                  value={stockDraft.name}
                  onChange={(event) => setStockDraft({ ...stockDraft, name: event.target.value })}
                  placeholder="Cotton shirts"
                />
              </Field>
              <Field label="SKU" htmlFor="stock-sku">
                <Input
                  id="stock-sku"
                  value={stockDraft.sku}
                  onChange={(event) => setStockDraft({ ...stockDraft, sku: event.target.value })}
                  placeholder="SHIRT-01"
                  className="font-mono text-xs uppercase"
                />
              </Field>
              <div className="sm:col-span-2">
                <Field
                  label="Item description"
                  htmlFor="stock-description"
                  hint="Copied onto a voucher line when this item is picked; still editable there."
                >
                  <textarea
                    id="stock-description"
                    rows={2}
                    value={stockDraft.description}
                    onChange={(event) =>
                      setStockDraft({ ...stockDraft, description: event.target.value })
                    }
                    placeholder="Mens cotton full-sleeve shirt, 40s count"
                    className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                  />
                </Field>
              </div>
              <Field label="GST category" htmlFor="stock-gst-category">
                <Select
                  id="stock-gst-category"
                  value={stockDraft.gstCategory}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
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
                label={stockDraft.gstCategory === 'SAC' ? 'SAC code' : 'HSN code'}
                htmlFor="stock-hsn"
              >
                <Input
                  id="stock-hsn"
                  value={stockDraft.hsn}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
                      hsn: event.target.value.replace(/[^\d]/g, '').slice(0, 8),
                    })
                  }
                  placeholder={stockDraft.gstCategory === 'SAC' ? '9983' : '6205'}
                  className="font-mono text-xs"
                />
              </Field>
              <Field
                label="Unit"
                htmlFor="stock-unit"
                hint={
                  dataset.units.length
                    ? `GST return prints ${uqcFor(stockDraft.unit, dataset.units)}`
                    : undefined
                }
              >
                <CreatableSelect
                  id="stock-unit"
                  value={stockDraft.unit}
                  onChange={(unit) => setStockDraft({ ...stockDraft, unit })}
                  options={unitNames.map((unit) => ({ value: unit, label: unit }))}
                  createLabel="+ Create new unit…"
                  create={{
                    title: 'Create unit of measure',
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
                      return { value: name };
                    },
                  }}
                />
              </Field>
              <Field label="GST rate" htmlFor="stock-gst">
                <Select
                  id="stock-gst"
                  value={stockDraft.gstRate}
                  onChange={(event) =>
                    setStockDraft({ ...stockDraft, gstRate: event.target.value })
                  }
                >
                  {[0, 5, 12, 18, 28].map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}%
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Godown" htmlFor="stock-godown">
                <CreatableSelect
                  id="stock-godown"
                  value={stockDraft.godown || godownNames[0]}
                  onChange={(godown) => setStockDraft({ ...stockDraft, godown })}
                  options={godownNames.map((name) => ({ value: name, label: name }))}
                  createLabel="+ Create new godown…"
                  create={{
                    title: 'Create godown',
                    nameLabel: 'Godown name',
                    namePlaceholder: 'Warehouse 2',
                    existingNames: godownNames,
                    onCreate: ({ name }) => {
                      dispatch({
                        type: 'godown/create',
                        clientId: client.id,
                        name,
                        actor: workingAs?.name || client.ownerName,
                      });
                      return { value: name };
                    },
                  }}
                />
              </Field>
              <Field label="Tracking" htmlFor="stock-tracking">
                <div className="flex h-9 items-center gap-4 text-xs text-foreground">
                  <label className="flex items-center gap-1.5">
                    <input
                      id="stock-batch"
                      type="checkbox"
                      checked={stockDraft.batchTracking}
                      onChange={(event) =>
                        setStockDraft({ ...stockDraft, batchTracking: event.target.checked })
                      }
                      className="size-3.5 accent-[var(--color-primary)]"
                    />
                    Batch
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      id="stock-serial"
                      type="checkbox"
                      checked={stockDraft.serialTracking}
                      onChange={(event) =>
                        setStockDraft({ ...stockDraft, serialTracking: event.target.checked })
                      }
                      className="size-3.5 accent-[var(--color-primary)]"
                    />
                    Serial
                  </label>
                </div>
              </Field>
              <Field label="Opening quantity" htmlFor="stock-qty">
                <Input
                  id="stock-qty"
                  inputMode="decimal"
                  value={stockDraft.openingQty}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
                      openingQty: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="0"
                  className="font-mono tabular-nums"
                />
              </Field>
              <Field label="Opening rate ₹" htmlFor="stock-rate">
                <Input
                  id="stock-rate"
                  inputMode="decimal"
                  value={stockDraft.openingRate}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
                      openingRate: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="0.00"
                  className="font-mono tabular-nums"
                />
              </Field>
              <Field label="Reorder level" htmlFor="stock-reorder">
                <Input
                  id="stock-reorder"
                  inputMode="decimal"
                  value={stockDraft.reorderLevel}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
                      reorderLevel: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="10"
                  className="font-mono tabular-nums"
                />
              </Field>
              {/* P-158 — a firm that buys in cartons and stocks in pieces records the order in
                  the unit the supplier quotes. The conversion lives on the item, because that is
                  where it is true: this supplier packs 24, that one packs 12. */}
              <Field
                label="Order unit"
                htmlFor="stock-order-unit"
                hint={
                  stockDraft.orderUnit
                    ? `${stockDraft.orderFactor || '—'} ${stockDraft.unit} per ${stockDraft.orderUnit}`
                    : 'Blank bills in the stock unit'
                }
              >
                <Select
                  id="stock-order-unit"
                  value={stockDraft.orderUnit}
                  onChange={(event) =>
                    setStockDraft({ ...stockDraft, orderUnit: event.target.value })
                  }
                >
                  <option value="">Same as stock unit</option>
                  {unitNames
                    .filter(
                      (unit) => unit.trim().toLowerCase() !== stockDraft.unit.trim().toLowerCase(),
                    )
                    .map((unit) => (
                      <option key={unit} value={unit}>
                        {unit}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Stock units per order unit" htmlFor="stock-order-factor">
                <Input
                  id="stock-order-factor"
                  inputMode="decimal"
                  disabled={!stockDraft.orderUnit}
                  value={stockDraft.orderFactor}
                  onChange={(event) =>
                    setStockDraft({
                      ...stockDraft,
                      orderFactor: event.target.value.replace(/[^\d.]/g, ''),
                    })
                  }
                  placeholder="12"
                  className="font-mono tabular-nums disabled:opacity-50"
                />
              </Field>
            </div>
            {/* UI-209 — Additional Item Details. A pick list, not free text, so the attribute
                filter on the item grid can group like with like. */}
            {dataset.attributes.length ? (
              <div className="rounded-sm border border-border bg-muted/20 p-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Additional item details
                </p>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  {dataset.attributes.map((dimension) => {
                    const saved = stockDraft.attributes[dimension.name] ?? '';
                    // An answer the group no longer offers stays visible, or editing the item
                    // would silently wipe a value the firm recorded years ago.
                    const options =
                      saved && !dimension.values.includes(saved)
                        ? [saved, ...dimension.values]
                        : dimension.values;
                    return (
                      <Field
                        key={dimension.id}
                        label={dimension.name}
                        htmlFor={`stock-att-${dimension.id}`}
                      >
                        <Select
                          id={`stock-att-${dimension.id}`}
                          value={saved}
                          onChange={(event) =>
                            setStockDraft({
                              ...stockDraft,
                              attributes: {
                                ...stockDraft.attributes,
                                [dimension.name]: event.target.value,
                              },
                            })
                          }
                        >
                          <option value="">Not set</option>
                          {options.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Opening stock value posts at{' '}
              {formatINRDecimal(
                round2(toNumber(stockDraft.openingQty) * toNumber(stockDraft.openingRate)),
              )}
              . Closing quantity follows sales, purchase, credit and debit notes on a moving
              average.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(deleteAccount)}
        onClose={() => setDeleteAccount(null)}
        title="Delete ledger?"
        description="The master is removed from the chart of accounts. Existing voucher postings stay in the books."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteAccount(null)}>
              Keep ledger
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmDeleteAccount}>
              Delete ledger
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-medium">{deleteAccount?.name}</span>
          <span className="text-muted-foreground">
            {' '}
            · {deleteAccount ? LEDGER_GROUP_LABEL[deleteAccount.group] : ''}
          </span>
        </p>
      </Dialog>

      <Dialog
        open={Boolean(deleteItem)}
        onClose={() => setDeleteItem(null)}
        title="Delete stock item?"
        description="Voucher lines keep their item names, but this item stops appearing in stock summaries."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteItem(null)}>
              Keep item
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmDeleteItem}>
              Delete item
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-medium">{deleteItem?.name}</span>
          <span className="font-mono text-xs text-muted-foreground"> · {deleteItem?.sku}</span>
        </p>
      </Dialog>

      <Dialog
        open={Boolean(unitDraft)}
        onClose={() => setUnitDraft(null)}
        title={unitDraft?.id ? 'Alter unit' : 'Create unit'}
        description="One unit, the GST code a return prints for it, and how it converts to a base unit."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setUnitDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveUnit}>
              {unitDraft?.id ? 'Save changes' : 'Create unit'}
            </Button>
          </>
        }
      >
        {unitDraft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Unit name" htmlFor="unit-name" error={unitError}>
                <Input
                  data-autofocus
                  id="unit-name"
                  value={unitDraft.name}
                  onChange={(event) => setUnitDraft({ ...unitDraft, name: event.target.value })}
                  placeholder="Carton"
                />
              </Field>
              <Field
                label="Word on the bill"
                htmlFor="unit-formal"
                hint="Optional. Leave blank to print the unit name."
              >
                <Input
                  id="unit-formal"
                  value={unitDraft.formalName}
                  onChange={(event) =>
                    setUnitDraft({ ...unitDraft, formalName: event.target.value })
                  }
                  placeholder="Carton (6 boxes)"
                />
              </Field>
              <Field
                label="GST unit code"
                htmlFor="unit-uqc"
                hint={uqcLabel(unitDraft.uqc) || 'The code GSTR-1 and the HSN summary print'}
              >
                <Select
                  id="unit-uqc"
                  value={unitDraft.uqc}
                  onChange={(event) => setUnitDraft({ ...unitDraft, uqc: event.target.value })}
                >
                  {GST_UNIT_CODES.map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.code} — {entry.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Decimal places"
                htmlFor="unit-decimals"
                hint="How finely a quantity may be typed."
              >
                <Select
                  id="unit-decimals"
                  value={unitDraft.decimals}
                  onChange={(event) => setUnitDraft({ ...unitDraft, decimals: event.target.value })}
                >
                  {[0, 1, 2, 3, 4].map((places) => (
                    <option key={places} value={places}>
                      {places}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Converts to" htmlFor="unit-base">
                <Select
                  id="unit-base"
                  value={unitDraft.baseUnit}
                  onChange={(event) => setUnitDraft({ ...unitDraft, baseUnit: event.target.value })}
                >
                  <option value="">This is a base unit</option>
                  {dataset.units
                    .filter(
                      (row) =>
                        row.id !== unitDraft.id &&
                        row.name.trim().toLowerCase() !== unitDraft.name.trim().toLowerCase(),
                    )
                    .map((row) => (
                      <option key={row.id} value={row.name}>
                        {row.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field
                label="How many of it"
                htmlFor="unit-factor"
                hint={
                  unitDraft.baseUnit
                    ? `1 ${unitDraft.name || 'unit'} = ${unitDraft.factor || 0} ${unitDraft.baseUnit} · ${unitChain} at base`
                    : 'Blank for a base unit'
                }
              >
                <Input
                  id="unit-factor"
                  inputMode="decimal"
                  disabled={!unitDraft.baseUnit}
                  value={unitDraft.factor}
                  onChange={(event) =>
                    setUnitDraft({ ...unitDraft, factor: event.target.value.replace(/[^\d.]/g, '') })
                  }
                  placeholder="12"
                  className="font-mono tabular-nums disabled:opacity-50"
                />
              </Field>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              A name is how a bill line finds its unit, so a second unit called the same thing is
              refused rather than merged. Deleting a unit that an item or a voucher still uses is
              refused the same way.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(deleteUnit)}
        onClose={() => setDeleteUnit(null)}
        title="Delete unit?"
        description="A unit an item master or a voucher line still names cannot be deleted."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteUnit(null)}>
              Keep unit
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmDeleteUnit}>
              Delete unit
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-medium">{deleteUnit?.name}</span>
          <span className="font-mono text-xs text-muted-foreground"> · {deleteUnit?.uqc}</span>
        </p>
        {deleteUnit ? (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Used by {usageOf(deleteUnit.name).items} item master(s) and{' '}
            {usageOf(deleteUnit.name).vouchers} voucher(s) in this company.
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(dimensionDraft)}
        onClose={() => setDimensionDraft(null)}
        title={dimensionDraft?.id ? 'Alter attribute group' : 'Create attribute group'}
        description="Brand, size, colour, gauge — the extra details a firm sorts its stock by."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDimensionDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveDimension}>
              {dimensionDraft?.id ? 'Save changes' : 'Create group'}
            </Button>
          </>
        }
      >
        {dimensionDraft ? (
          <div className="space-y-3">
            <Field label="Group name" htmlFor="dimension-name" error={dimensionError}>
              <Input
                data-autofocus
                id="dimension-name"
                value={dimensionDraft.name}
                onChange={(event) =>
                  setDimensionDraft({ ...dimensionDraft, name: event.target.value })
                }
                placeholder="Size"
              />
            </Field>
            <Field
              label="Values, separated by commas"
              htmlFor="dimension-values"
              hint="These are the choices the item master and the stock filter offer."
            >
              <Input
                id="dimension-values"
                value={dimensionDraft.values}
                onChange={(event) =>
                  setDimensionDraft({ ...dimensionDraft, values: event.target.value })
                }
                placeholder="38, 40, 42, 44"
              />
            </Field>
            {dimensionDraft.values.trim() ? (
              <div className="flex flex-wrap gap-1">
                {dimensionDraft.values
                  .split(',')
                  .map((value) => value.trim())
                  .filter(Boolean)
                  .map((value) => (
                    <span
                      key={value}
                      className="rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      {value}
                    </span>
                  ))}
              </div>
            ) : null}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Renaming the group moves the answers already saved on items, so a firm that decides
              “Colour” should read “Shade” does not lose a single item detail.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(deleteDimension)}
        onClose={() => setDeleteDimension(null)}
        title="Delete attribute group?"
        description="Items keep their other details; the answer for this group is removed with it."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteDimension(null)}>
              Keep group
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmDeleteDimension}>
              Delete group
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-medium">{deleteDimension?.name}</span>
          <span className="font-mono text-xs text-muted-foreground">
            {' '}
            · {deleteDimension?.values.join(', ')}
          </span>
        </p>
      </Dialog>

      <Dialog
        open={Boolean(movementItem)}
        onClose={() => setMovementItem(null)}
        title={movementItem?.name ?? 'Stock item'}
        description={
          movementRow
            ? `${movementRow.item.sku} · closing ${movementRow.closingQty} ${movementRow.item.unit} · ${formatINR(movementRow.closingValue)}`
            : undefined
        }
        size="lg"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setMovementItem(null)}>
            Close
          </Button>
        }
      >
        {movementRow ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ['Opening', `${movementRow.openingQty} ${movementRow.item.unit}`],
                ['Inward', `${movementRow.inQty}`],
                ['Outward', `${movementRow.outQty}`],
                ['Avg rate', formatINRDecimal(movementRow.avgRate)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-sm border border-border bg-muted/40 px-3 py-2">
                  <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    {label}
                  </p>
                  <p className="mt-0.5 font-mono text-sm tabular-nums">{value}</p>
                </div>
              ))}
            </div>
            {movementRow.movements.length === 0 ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Package className="size-3.5" />
                No stock movements yet. Post an item-wise sales or purchase voucher.
              </p>
            ) : (
              <Table minWidth={620}>
                <THead>
                  <tr>
                    <Th>Date</Th>
                    <Th>Voucher</Th>
                    <Th>Type</Th>
                    <Th>Party</Th>
                    <Th align="right">In</Th>
                    <Th align="right">Out</Th>
                    <Th align="right">Rate</Th>
                  </tr>
                </THead>
                <tbody>
                  {movementRow.movements
                    .slice()
                    .reverse()
                    .map((movement) => (
                      <Tr key={movement.id}>
                        <Td mono>{movement.date}</Td>
                        <Td mono>{movement.voucherNumber}</Td>
                        <Td>{VOUCHER_META[movement.type].label}</Td>
                        <Td>{movement.partyName}</Td>
                        <Td align="right" mono>
                          {movement.direction === 'in' ? movement.qty : '—'}
                        </Td>
                        <Td align="right" mono>
                          {movement.direction === 'out' ? movement.qty : '—'}
                        </Td>
                        <Td align="right" mono>
                          {formatINRDecimal(movement.rate)}
                        </Td>
                      </Tr>
                    ))}
                </tbody>
              </Table>
            )}
            <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              <BookOpen className="size-3" />
              Moving average valuation · demo stock ledger
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(masterAction)}
        onClose={() => setMasterAction(null)}
        title={
          masterAction === 'delete'
            ? 'Delete which ledger?'
            : masterAction === 'alter'
              ? 'Alter which ledger?'
              : 'Ledger master'
        }
        description="Alt+A alters and Alt+D deletes a ledger in Tally. Pick the ledger this key should act on."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setMasterAction(null)}>
              Close
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setMasterAction(null);
                openAccount();
              }}
            >
              <Plus className="size-3.5" />
              New ledger
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            data-autofocus
            value={actionQuery}
            onChange={(event) => setActionQuery(event.target.value)}
            placeholder="Search ledgers or groups"
            aria-label="Search ledgers to alter or delete"
          />
          {actionAccounts.length === 0 ? (
            <p className="rounded-sm border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
              No ledger matches “{actionQuery}”.
            </p>
          ) : (
            <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-sm border border-border">
              {actionAccounts.map((account) => {
                const isDelete = masterAction === 'delete';
                const disabled = isDelete && account.isSystem;
                return (
                  <li key={account.id}>
                    <button
                      type="button"
                      disabled={disabled}
                      title={disabled ? 'System ledgers cannot be deleted' : undefined}
                      onClick={() => {
                        setMasterAction(null);
                        if (isDelete) {
                          setDeleteAccount(account);
                        } else {
                          openAccount(account);
                        }
                      }}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-40"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{account.name}</span>
                        <span className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                          {LEDGER_GROUP_LABEL[account.group]}
                          {account.isSystem ? ' · system' : ''}
                        </span>
                      </span>
                      {isDelete ? (
                        <Trash2 className="size-3.5 text-muted-foreground" />
                      ) : (
                        <Pencil className="size-3.5 text-muted-foreground" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Dialog>
    </div>
  );
}

function balanceLabel(value: number): string {
  if (value === 0) return '—';
  return value < 0 ? `Cr ${formatINR(Math.abs(value))}` : `Dr ${formatINR(value)}`;
}
