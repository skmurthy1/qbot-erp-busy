import { Banknote, Building2, Download, Plus, Trash2, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { financialYearLabel, formatShortDate } from '@/lib/date';
import { formatINR, round2, toNumber } from '@/lib/money';
import { nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { uid } from '@/lib/id';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import {
  ASSET_CLASSES,
  SCHEDULE_II_LIVES,
  assetClassFor,
  assetRegister,
  blockTotals,
  disposalEffect,
  journeyWarnings,
  postDepreciationJourney,
  registerTotals,
  residualWarning,
  scheduleIIForCategory,
  usefulLifeForCategory,
  type AssetRegisterRow,
} from '@/lib/assets';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset, FixedAsset, Voucher } from '@/types/erp';

/**
 * Fixed assets, depreciation blocks and disposals (blueprint §31.5 / UI-603).
 * The register is block-wise — gross cost, accumulated and written-down value
 * per asset, the Schedule II life it was defaulted from, and a one-click
 * depreciation journal (Dr Depreciation / Cr the asset ledger).
 *
 * Nothing is computed twice: the charge comes from lib/assets, and the
 * `asset/depreciate` action posts exactly the row the table shows.
 */

type TabId = 'register' | 'blocks' | 'lives';

const TABS: { id: TabId; label: string }[] = [
  { id: 'register', label: 'Register' },
  { id: 'blocks', label: 'Block totals' },
  { id: 'lives', label: 'Schedule II lives' },
];

interface AssetDraft {
  name: string;
  category: string;
  purchaseDate: ISODate;
  cost: string;
  salvageValue: string;
  usefulYears: string;
  method: 'slm' | 'wdv';
  block: string;
  ledgerName: string;
}

function blankDraft(today: ISODate): AssetDraft {
  return {
    name: '',
    category: 'Computers',
    purchaseDate: today,
    cost: '',
    salvageValue: '',
    usefulYears: '',
    method: 'wdv',
    block: '',
    ledgerName: '',
  };
}

/** Cash / bank ledgers a disposal can be paid into. */
function paymentLedgers(dataset: ErpDataset): string[] {
  const names = dataset.accounts
    .filter((account) => account.group === 'bank' || account.group === 'cash')
    .map((account) => account.name);
  return names.length ? names : ['Bank', 'Cash'];
}

function registerCsvRows(rows: AssetRegisterRow[]): (string | number)[][] {
  return [
    [
      'Asset',
      'Class',
      'Block',
      'Put to use',
      'Method',
      'Life (yrs)',
      'Rate %',
      'Cost',
      'Accumulated',
      'WDV',
      'Residual',
      'Posted years',
      'Next year',
      'Next charge',
    ],
    ...rows.map((row) => [
      row.name,
      row.category,
      row.block,
      row.putToUse,
      row.method === 'wdv' ? 'WDV' : 'SLM',
      row.usefulYears,
      row.ratePercent,
      row.cost,
      row.accumulated,
      row.wdv,
      row.salvageValue,
      row.postedYears.join(' ') || '—',
      row.nextYear ?? '—',
      row.nextCharge,
    ]),
  ];
}

export function AssetsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('register');
  const [query, setQuery] = useState('');
  const [blockOnly, setBlockOnly] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<AssetDraft>(() => blankDraft(today));
  const [depRow, setDepRow] = useState<AssetRegisterRow | null>(null);
  const [disposeRow, setDisposeRow] = useState<AssetRegisterRow | null>(null);
  const [deleteRow, setDeleteRow] = useState<AssetRegisterRow | null>(null);
  const [proceeds, setProceeds] = useState('');
  const [proceedsLedger, setProceedsLedger] = useState('Bank');
  const [lifeFilter, setLifeFilter] = useState('');

  const rows = useMemo(() => assetRegister(dataset, today), [dataset, today]);
  const totals = useMemo(() => registerTotals(rows), [rows]);
  const blocks = useMemo(() => blockTotals(rows), [rows]);
  const currentYear = financialYearLabel(today);
  const chargeThisYear = round2(
    rows.filter((row) => row.nextYear === currentYear).reduce((sum, row) => sum + row.nextCharge, 0),
  );

  const filtered = useMemo(
    () =>
      rows
        .filter((row) => (blockOnly ? row.block === blockOnly : true))
        .filter((row) =>
          query.trim()
            ? `${row.name} ${row.category} ${row.block}`.toLowerCase().includes(query.trim().toLowerCase())
            : true,
        )
        .sort((left, right) => right.wdv - left.wdv),
    [rows, query, blockOnly],
  );

  const categoryProfile = assetClassFor(draft.category);
  const draftCost = toNumber(draft.cost);
  const draftResidual = toNumber(draft.salvageValue);
  const draftWarning = residualWarning({ cost: draftCost, salvageValue: draftResidual });
  const journey = depRow
    ? postDepreciationJourney(depRow.asset, depRow.nextYear ?? currentYear, {
        clientId: client.id,
        date: today,
        dataset,
      })
    : null;
  const warnings = journey && depRow ? journeyWarnings(journey, depRow.asset, dataset) : [];
  const disposeAmount = round2(toNumber(proceeds));
  const disposeMath = disposeRow ? disposalEffect(disposeRow.asset, disposeAmount, today) : null;

  function setDraftField(patch: Partial<AssetDraft>) {
    setDraft((current) => {
      const next = { ...current, ...patch };
      if ('category' in patch) {
        const profile = assetClassFor(next.category);
        next.usefulYears = String(profile && profile.years > 0 ? profile.years : 0);
        next.block = profile ? profile.block : next.block;
      }
      return next;
    });
  }

  function submitAsset() {
    const name = draft.name.trim();
    const cost = round2(draftCost);
    if (!name) {
      toast('Give the asset a name.', 'error');
      return;
    }
    if (!(cost > 0)) {
      toast('Cost must be more than zero.', 'error');
      return;
    }
    const usefulYears = Math.max(0, Math.round(toNumber(draft.usefulYears, 5)));
    const salvageValue = round2(Math.min(cost, Math.max(0, draftResidual)));
    const asset: FixedAsset = {
      id: uid('fa'),
      name,
      category: draft.category.trim() || 'Tangible',
      purchaseDate: draft.purchaseDate,
      cost,
      salvageValue,
      usefulYears,
      method: draft.method,
      block:
        draft.block.trim() ||
        assetClassFor(draft.category)?.block ||
        'Fixed Assets › Tangible Assets',
      depreciation: [],
      ledgerName: draft.ledgerName.trim() || name,
    };
    dispatch({ type: 'asset/create', clientId: client.id, asset });
    setAdding(false);
    setDraft(blankDraft(today));
    toast(`${name} added to ${asset.block}.`, 'success');
  }

  function confirmDepreciate() {
    if (!depRow || !journey) {
      toast('Nothing to charge for this block this year.', 'error');
      setDepRow(null);
      return;
    }
    dispatch({
      type: 'asset/depreciate',
      clientId: client.id,
      assetId: depRow.asset.id,
      year: journey.year,
    });
    toast(`${formatINR(journey.charge)} depreciation booked for ${journey.year}.`, 'success');
    setDepRow(null);
  }

  function confirmDispose() {
    if (!disposeRow || !disposeMath) return;
    const wdv = disposeMath.wdv;
    const taken = disposeAmount;
    if (taken < 0) {
      toast('Sale proceeds cannot be negative.', 'error');
      return;
    }
    const stamp = new Date().toISOString();
    const created: Voucher[] = [];
    const assetName = disposeRow.name;
    const assetLedger = disposeRow.ledgerName;
    // The ledger engine gives a journal one debit and one credit of the same
    // amount (§17), so a disposal is posted as two balanced legs.
    function postJournal(debit: string, credit: string, amount: number, narration: string) {
      if (!(amount > 0)) return;
      const voucher: Voucher = {
        id: uid('vch'),
        clientId: client.id,
        number: nextVoucherNumber(
          [...dataset.vouchers.filter((row) => !row.deleted), ...created],
          'journal',
          today,
        ),
        type: 'journal',
        date: today,
        partyName: assetName,
        narration,
        lines: [
          { ledgerName: debit, taxable: amount, gstRate: 0 },
          { ledgerName: credit, taxable: amount, gstRate: 0 },
        ],
        subtotal: amount,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: amount,
        createdAt: stamp,
        status: 'posted',
        postedAt: stamp,
      };
      created.push(voucher);
      dispatch({
        type: 'voucher/create',
        clientId: client.id,
        voucher,
        entries: voucherToLedgerEntries(voucher, dataset.accounts),
      });
    }

    if (taken <= wdv) {
      postJournal(
        'Loss on Disposal of Assets',
        assetLedger,
        round2(wdv - taken),
        `Loss on disposal · ${assetName}`,
      );
      postJournal(proceedsLedger, assetLedger, taken, `Disposal proceeds · ${assetName}`);
    } else {
      postJournal(proceedsLedger, assetLedger, wdv, `Disposal proceeds · ${assetName}`);
      postJournal(
        proceedsLedger,
        'Profit on Disposal of Assets',
        round2(taken - wdv),
        `Gain on disposal · ${assetName}`,
      );
    }
    dispatch({ type: 'asset/delete', clientId: client.id, assetId: disposeRow.asset.id });
    toast(
      `${assetName} retired · ${taken > wdv ? 'gain' : 'loss'} ${formatINR(
        Math.abs(taken - wdv),
      )} posted.`,
      'success',
    );
    setDisposeRow(null);
    setProceeds('');
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §31.5 Fixed assets · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Asset register &amp; depreciation</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Asset, class or block"
            className="h-10 w-52"
            aria-label="Filter assets"
          />
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(
                `asset-register-${today}.csv`,
                toCsv(registerCsvRows(filtered)),
                'text/csv',
              )
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Register CSV
          </Button>
          <Button
            onClick={() => {
              setDraft(blankDraft(today));
              setAdding(true);
            }}
          >
            <Plus className="mr-1 size-4" aria-hidden />
            Add asset
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Gross block" value={formatINR(totals.cost)} note={`${totals.count} assets`} />
        <KpiCard label="Accumulated depreciation" value={formatINR(totals.accumulated)} note="Cost less WDV" />
        <KpiCard label="Net book value" value={formatINR(totals.wdv)} note="As at the report date" />
        <KpiCard
          label={`Charge for ${currentYear}`}
          value={formatINR(chargeThisYear)}
          note="Years not yet posted"
        />
      </div>

      {!dataset.features.fixedAssets ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <Building2 className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            Fixed assets are switched off for this company (F11), so the voucher screens will not
            offer the asset masters. The register below still reads correctly.
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({ type: 'features/set', clientId: client.id, patch: { fixedAssets: true } });
              toast('Fixed assets enabled.', 'success');
            }}
          >
            Enable
          </Button>
        </p>
      ) : null}

      <Tabs items={TABS} value={tab} onChange={(id) => setTab(id as TabId)} ariaLabel="Asset views" />

      {tab === 'register' ? (
        <div className="space-y-3">
          <SegmentedControl
            ariaLabel="Block filter"
            value={blockOnly || 'all'}
            onChange={(id) => setBlockOnly(id === 'all' ? '' : id)}
            items={[
              { id: 'all', label: 'All blocks', count: rows.length },
              ...blocks.map((block) => ({
                id: block.block,
                label: block.block.split('›').pop()?.trim() ?? block.block,
                count: block.count,
              })),
            ]}
          />
          <Table minWidth={1080}>
            <THead>
              <Tr>
                <Th>Asset</Th>
                <Th>Block</Th>
                <Th align="right">Put to use</Th>
                <Th align="right">Rate</Th>
                <Th align="right">Cost</Th>
                <Th align="right">Accumulated</Th>
                <Th align="right">WDV</Th>
                <Th align="right">Next charge</Th>
                <Th align="right">Actions</Th>
              </Tr>
            </THead>
            {filtered.length === 0 ? (
              <Tr>
                <Td colSpan={9} className="text-muted-foreground">
                  {rows.length ? 'No asset matches this filter.' : 'No assets yet — add the first block above.'}
                </Td>
              </Tr>
            ) : null}
            {filtered.map((row) => (
              <AssetRow
                key={row.asset.id}
                row={row}
                expanded={expanded === row.asset.id}
                onToggle={() => setExpanded(expanded === row.asset.id ? null : row.asset.id)}
                onDepreciate={() => setDepRow(row)}
                onDispose={() => {
                  setDisposeRow(row);
                  setProceeds(String(row.wdv));
                  setProceedsLedger(paymentLedgers(dataset)[0]);
                }}
                onDelete={() => setDeleteRow(row)}
              />
            ))}
          </Table>
        </div>
      ) : null}

      {tab === 'blocks' ? (
        <Table minWidth={760}>
          <THead>
            <Tr>
              <Th>Depreciation block</Th>
              <Th align="right">Assets</Th>
              <Th align="right">Gross cost</Th>
              <Th align="right">Accumulated</Th>
              <Th align="right">Written-down value</Th>
            </Tr>
          </THead>
          {blocks.map((block) => (
            <Tr key={block.block}>
              <Td>{block.block}</Td>
              <Td align="right" mono>
                {block.count}
              </Td>
              <Td align="right" mono>
                {formatINR(block.cost)}
              </Td>
              <Td align="right" mono>
                {formatINR(block.accumulated)}
              </Td>
              <Td align="right" mono className="font-semibold">
                {formatINR(block.wdv)}
              </Td>
            </Tr>
          ))}
          {blocks.length ? (
            <Tr className="bg-muted/40">
              <Td className="font-semibold">Total</Td>
              <Td align="right" mono>
                {totals.count}
              </Td>
              <Td align="right" mono>
                {formatINR(totals.cost)}
              </Td>
              <Td align="right" mono>
                {formatINR(totals.accumulated)}
              </Td>
              <Td align="right" mono className="font-semibold">
                {formatINR(totals.wdv)}
              </Td>
            </Tr>
          ) : null}
        </Table>
      ) : null}

      {tab === 'lives' ? (
        <div className="space-y-3">
          <SegmentedControl
            ariaLabel="Class filter"
            value={lifeFilter || 'all'}
            onChange={(id) => setLifeFilter(id === 'all' ? '' : id)}
            items={[
              { id: 'all', label: 'All classes', count: SCHEDULE_II_LIVES.length },
              ...ASSET_CLASSES.map((profile) => ({
                id: profile.id,
                label: profile.label,
                count: profile.livesIds.length,
              })),
            ]}
          />
          <Table minWidth={900}>
            <THead>
              <Tr>
                <Th>Schedule II Part C asset class</Th>
                <Th align="right">Useful life</Th>
                <Th>Income-tax block</Th>
                <Th>Books roll-up</Th>
              </Tr>
            </THead>
            {(lifeFilter
              ? SCHEDULE_II_LIVES.filter((life) => assetClassFor(life.id)?.id === lifeFilter)
              : SCHEDULE_II_LIVES
            ).map((life) => (
              <Tr key={life.id}>
                <Td>{life.description}</Td>
                <Td align="right" mono>
                  {life.years} yrs
                </Td>
                <Td>{life.itBlock}</Td>
                <Td className="text-xs text-muted-foreground">{assetClassFor(life.id)?.label ?? '—'}</Td>
              </Tr>
            ))}
          </Table>
          <p className="text-xs text-muted-foreground">
            Companies Act 2013 Schedule II Part C (GSR 27(E) dated 31-03-2014) supplies the default
            life; each asset may override it, and a residual above 5% of cost needs a disclosure.
            CWIP carries no life and is frozen until capitalised.
          </p>
        </div>
      ) : null}

      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add a fixed asset"
        description="Useful life and block default from Companies Act Schedule II; both stay editable."
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button onClick={submitAsset}>Save asset</Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Asset name">
            <Input
              value={draft.name}
              onChange={(event) => setDraftField({ name: event.target.value })}
              placeholder="Dell PowerEdge R650"
            />
          </Field>
          <Field label="Class">
            <Select value={draft.category} onChange={(event) => setDraftField({ category: event.target.value })}>
              {ASSET_CLASSES.map((profile) => (
                <option key={profile.id} value={profile.label}>
                  {profile.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date put to use" hint="Schedule II charges pro rata from this date.">
            <Input
              type="date"
              value={draft.purchaseDate}
              onChange={(event) => setDraftField({ purchaseDate: event.target.value as ISODate })}
            />
          </Field>
          <Field
            label="Method"
            hint={categoryProfile ? `Income-tax WDA for the class is ${categoryProfile.wdaPercent}%.` : undefined}
          >
            <Select
              value={draft.method}
              onChange={(event) => setDraftField({ method: event.target.value as 'slm' | 'wdv' })}
            >
              <option value="wdv">Written-down value</option>
              <option value="slm">Straight line</option>
            </Select>
          </Field>
          <Field label="Cost (₹)">
            <Input
              inputMode="decimal"
              value={draft.cost}
              onChange={(event) => setDraftField({ cost: event.target.value })}
              placeholder="450000"
            />
          </Field>
          <Field
            label="Residual / salvage (₹)"
            hint={draftWarning || 'Ordinarily capped at 5% of cost.'}
            error={draftWarning || undefined}
          >
            <Input
              inputMode="decimal"
              value={draft.salvageValue}
              onChange={(event) => setDraftField({ salvageValue: event.target.value })}
              placeholder="0"
            />
          </Field>
          <Field label="Useful life (years)" hint="0 freezes the block — land, or CWIP not yet capitalised.">
            <Input
              inputMode="numeric"
              value={draft.usefulYears}
              onChange={(event) => setDraftField({ usefulYears: event.target.value })}
            />
          </Field>
          <Field label="Depreciation block">
            <Input
              value={draft.block}
              onChange={(event) => setDraftField({ block: event.target.value })}
              placeholder="Fixed Assets › Tangible Assets"
            />
          </Field>
          <Field
            label="Asset ledger"
            hint="The credit side of every depreciation journal — create it under Fixed Assets first."
            className="sm:col-span-2"
          >
            <Input
              value={draft.ledgerName}
              onChange={(event) => setDraftField({ ledgerName: event.target.value })}
              placeholder={draft.name || 'Asset ledger name'}
            />
          </Field>
        </div>
        {categoryProfile ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Schedule II lives for this class:{' '}
            {scheduleIIForCategory(draft.category)
              .map((life) => `${life.description} (${life.years} yrs)`)
              .join(' · ') || 'no depreciation — capitalise before charging'}
            {` · default ${usefulLifeForCategory(draft.category)} yrs · reports under ${categoryProfile.scheduleIII}`}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(depRow)}
        onClose={() => setDepRow(null)}
        title="Book depreciation"
        description={
          depRow
            ? `${depRow.name} · ${depRow.method === 'wdv' ? 'written-down value' : 'straight line'} at ${depRow.ratePercent}%`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDepRow(null)}>
              Cancel
            </Button>
            <Button disabled={!journey} onClick={confirmDepreciate}>
              <Wand2 className="mr-1 size-4" aria-hidden />
              Post journal
            </Button>
          </>
        }
      >
        {journey ? (
          <div className="space-y-3">
            <Table minWidth={520}>
              <THead>
                <Tr>
                  <Th>Ledger</Th>
                  <Th align="right">Debit</Th>
                  <Th align="right">Credit</Th>
                </Tr>
              </THead>
              <Tr>
                <Td>{journey.debitLedger}</Td>
                <Td align="right" mono>
                  {formatINR(journey.charge)}
                </Td>
                <Td align="right" mono>—</Td>
              </Tr>
              <Tr>
                <Td>{journey.creditLedger}</Td>
                <Td align="right" mono>—</Td>
                <Td align="right" mono>
                  {formatINR(journey.charge)}
                </Td>
              </Tr>
            </Table>
            <p className="text-sm">
              {journey.year}: opening {formatINR(journey.opening)} → closing {formatINR(journey.closing)}.
            </p>
            {warnings.map((warning) => (
              <p key={warning} className="rounded-sm border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                {warning}
              </p>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {depRow?.fullyDepreciated
              ? 'This block has reached its residual value — nothing left to charge.'
              : 'No charge falls due for this asset in the selected year.'}
          </p>
        )}
      </Dialog>

      <Dialog
        open={Boolean(deleteRow)}
        onClose={() => setDeleteRow(null)}
        title="Delete this asset?"
        description={
          deleteRow
            ? `${deleteRow.name} · cost ${formatINR(deleteRow.cost)}, written-down value ${formatINR(deleteRow.wdv)}`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteRow(null)}>
              Keep asset
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleteRow) return;
                dispatch({ type: 'asset/delete', clientId: client.id, assetId: deleteRow.asset.id });
                toast(`${deleteRow.name} removed from the register.`, 'default');
                setDeleteRow(null);
              }}
            >
              <Trash2 className="mr-1 size-4" aria-hidden />
              Delete asset
            </Button>
          </>
        }
      >
        <p className="text-sm">
          The register row and its depreciation schedule are removed. Depreciation journals already
          posted stay in the books, so reconcile them or use Dispose instead when the asset was sold.
        </p>
      </Dialog>

      <Dialog
        open={Boolean(disposeRow)}
        onClose={() => setDisposeRow(null)}
        title="Dispose an asset"
        description={
          disposeRow
            ? `${disposeRow.name} · book value ${formatINR(disposeRow.wdv)} as at ${formatShortDate(today)}`
            : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDisposeRow(null)}>
              Cancel
            </Button>
            <Button onClick={confirmDispose}>
              <Banknote className="mr-1 size-4" aria-hidden />
              Post disposal journals
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Sale proceeds (₹)" hint="0 for scrap or a straight write-off.">
            <Input inputMode="decimal" value={proceeds} onChange={(event) => setProceeds(event.target.value)} />
          </Field>
          <Field label="Proceeds into">
            <Select value={proceedsLedger} onChange={(event) => setProceedsLedger(event.target.value)}>
              {paymentLedgers(dataset).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {disposeMath ? (
          <div className="mt-3 space-y-1 text-sm">
            <p>
              Written-down value <span className="font-mono">{formatINR(disposeMath.wdv)}</span> · proceeds{' '}
              <span className="font-mono">{formatINR(disposeAmount)}</span>
            </p>
            <p className={cn('font-semibold', disposeMath.gain > 0 ? 'text-brand-green' : 'text-brand-red')}>
              {disposeMath.gain > 0
                ? `Gain on disposal ${formatINR(disposeMath.gain)} → credited to Profit on Disposal of Assets`
                : disposeMath.loss > 0
                  ? `Loss on disposal ${formatINR(disposeMath.loss)} → debited to Loss on Disposal of Assets`
                  : 'Disposal at book value — no gain or loss.'}
            </p>
            <p className="text-xs text-muted-foreground">
              The journals clear the block to nil and the asset leaves the register; the depreciation
              history stays in the audit trail.
            </p>
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}

function AssetRow({
  row,
  expanded,
  onToggle,
  onDepreciate,
  onDispose,
  onDelete,
}: {
  row: AssetRegisterRow;
  expanded: boolean;
  onToggle: () => void;
  onDepreciate: () => void;
  onDispose: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <Tr>
        <Td>
          <button type="button" onClick={onToggle} className="text-left font-medium">
            {row.name}
          </button>
          <p className="text-[11px] text-muted-foreground">
            {row.category}
            {row.fullyDepreciated ? ' · fully depreciated' : ''}
          </p>
        </Td>
        <Td className="text-xs">{row.block}</Td>
        <Td align="right" mono>
          {formatShortDate(row.putToUse)}
          <span className="ml-1 text-[10px] text-muted-foreground">{row.monthsInFirstYear}m</span>
        </Td>
        <Td align="right" mono>
          {row.method === 'wdv' ? 'WDV' : 'SLM'} {row.ratePercent}% / {row.usefulYears}y
        </Td>
        <Td align="right" mono>
          {formatINR(row.cost)}
        </Td>
        <Td align="right" mono>
          {formatINR(row.accumulated)}
        </Td>
        <Td align="right" mono className="font-semibold">
          {formatINR(row.wdv)}
        </Td>
        <Td align="right" mono>
          {row.nextYear ? `${row.nextYear} · ${formatINR(row.nextCharge)}` : '—'}
        </Td>
        <Td align="right">
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="sm" disabled={!row.nextYear || row.nextCharge <= 0} onClick={onDepreciate}>
              Depreciate
            </Button>
            <Button variant="ghost" size="sm" onClick={onDispose}>
              Dispose
            </Button>
            <Button variant="ghost" size="sm" onClick={onDelete} aria-label={`Delete ${row.name}`}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        </Td>
      </Tr>
      {expanded ? (
        <Tr>
          <Td colSpan={9} className="bg-muted/20">
            <div className="space-y-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Year-wise schedule · residual floor {formatINR(row.salvageValue)}
              </p>
              <Table minWidth={520}>
                <THead>
                  <Tr>
                    <Th>Financial year</Th>
                    <Th align="right">Opening</Th>
                    <Th align="right">Charge</Th>
                    <Th align="right">Closing</Th>
                    <Th>Books</Th>
                  </Tr>
                </THead>
                {row.schedule.map((entry) => (
                  <Tr key={entry.year}>
                    <Td mono>{entry.year}</Td>
                    <Td align="right" mono>
                      {formatINR(entry.opening)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(entry.charge)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(entry.closing)}
                    </Td>
                    <Td className="text-xs">
                      {entry.posted ? (
                        <span className="text-brand-green">posted</span>
                      ) : (
                        <span className="text-muted-foreground">projection</span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Table>
            </div>
          </Td>
        </Tr>
      ) : null}
    </>
  );
}
