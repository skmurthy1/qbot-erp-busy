import { Check, ImagePlus, Package, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { CreatableSelect } from '@/components/ui/CreatableSelect';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { StockItem } from '@/types/erp';
import { uid } from '@/lib/id';
import {
  EMPTY_ITEM_DRAFT,
  GST_RATES,
  PENDING_ITEM_KEY,
  draftFromItem,
  hsnError,
  itemErrors,
  itemFromDraft,
  itemGroups,
  itemMatches,
  lookupHsn,
  type ItemDraft,
} from '@/lib/itemMaster';
import { unitNameOptions, isKnownUqc } from '@/lib/units';
import { masterListsOf, uniqueNames } from '@/lib/masterLists';
import {
  clearMasterHandoff,
  peekMasterHandoff,
  settleMasterHandoff,
} from '@/lib/masterHandoff';
import { navigate } from '@/lib/route';
import { formatINRDecimal } from '@/lib/money';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

const MAX_IMAGE_BYTES = 300 * 1024;
const PRICE_LISTS = ['Retail', 'Wholesale', 'MRP', 'Self value'];

function TextField({
  id,
  label,
  value,
  onChange,
  hint,
  placeholder,
  className,
  mono,
  list,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  placeholder?: string;
  className?: string;
  mono?: boolean;
  list?: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} className={className}>
      <Input
        id={id}
        list={list}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className={mono ? 'font-mono' : undefined}
      />
    </Field>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  hint,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} className={className}>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/[^\d.]/g, ''))}
        className="font-mono tabular-nums"
      />
    </Field>
  );
}

function CheckField({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-xs leading-relaxed">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-3.5 accent-primary"
      />
      <span>{label}</span>
    </label>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-sm border border-border bg-card p-3">
      <div>
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          {title}
        </p>
        {note ? <p className="mt-0.5 text-xs text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function ItemMasterView({ client }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);
  const canManage = can('masters.manage');

  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'notes' | 'optional' | 'aliases' | 'image' | null>(null);
  const [hsnOpen, setHsnOpen] = useState(false);
  /** The voucher this master was opened from, if any — saving returns there. */
  const handoff = useRef(peekMasterHandoff());
  const handoffSettled = useRef(false);

  useEffect(
    () => () => {
      // Leaving the master without saving abandons the return trip.
      if (!handoffSettled.current) clearMasterHandoff();
    },
    [],
  );

  const unitNames = useMemo(
    () => uniqueNames(unitNameOptions(dataset.units), draft?.unit ? [draft.unit] : []),
    [dataset.units, draft?.unit],
  );
  const lists = useMemo(() => masterListsOf(dataset), [dataset]);
  const groups = useMemo(
    () => uniqueNames(itemGroups(dataset.stockItems), lists.itemGroups),
    [dataset.stockItems, lists.itemGroups],
  );
  const taxCategories = useMemo(
    () =>
      uniqueNames(
        dataset.stockItems.map((item) => item.taxCategory ?? ''),
        lists.taxCategories,
      ),
    [dataset.stockItems, lists.taxCategories],
  );
  const priceLists = useMemo(
    () =>
      uniqueNames(
        PRICE_LISTS,
        lists.priceLists,
        dataset.stockItems.map((item) => item.salesPriceList ?? ''),
      ),
    [dataset.stockItems, lists.priceLists],
  );
  const godownNames = useMemo(
    () => uniqueNames(['Main godown'], dataset.godowns.map((godown) => godown.name)),
    [dataset.godowns],
  );
  const rows = useMemo(
    () =>
      dataset.stockItems
        .filter((item) => itemMatches(item, query))
        .sort((left, right) => left.name.localeCompare(right.name)),
    [dataset.stockItems, query],
  );

  const startNew = () => {
    setError('');
    setPanel(null);
    setHsnOpen(false);
    setDraft({ ...EMPTY_ITEM_DRAFT, unit: unitNames[0] ?? 'Nos' });
  };

  const openItem = (item: StockItem) => {
    setError('');
    setPanel(null);
    setHsnOpen(false);
    setDraft(draftFromItem(item));
  };

  useEffect(() => {
    const stored = window.sessionStorage.getItem(PENDING_ITEM_KEY);
    if (!stored) return;
    window.sessionStorage.removeItem(PENDING_ITEM_KEY);
    try {
      const target = JSON.parse(stored) as { id?: string; create?: boolean; draft?: Partial<ItemDraft> };
      if (target.id) {
        const item = dataset.stockItems.find((row) => row.id === target.id);
        if (item) openItem(item);
      } else if (target.draft) {
        setError('');
        setPanel(null);
        setHsnOpen(false);
        setDraft({ ...EMPTY_ITEM_DRAFT, unit: unitNames[0] ?? 'Nos', ...target.draft });
      } else if (target.create) {
        startNew();
      }
    } catch {
      // A malformed request leaves the list open; there is nothing to restore.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patch = (next: Partial<ItemDraft>) =>
    setDraft((current) => (current ? { ...current, ...next } : current));

  const save = () => {
    if (!draft) return;
    if (!canManage) {
      toast(`${operator?.name ?? 'This role'} cannot create or alter item masters.`, 'error');
      return;
    }
    const problems = itemErrors(draft, dataset.stockItems);
    if (problems.length) {
      setError(problems[0]);
      return;
    }
    const built = itemFromDraft(draft);
    const item: StockItem = { ...built, id: draft.id ?? uid('item') };
    dispatch({
      type: draft.id ? 'stock/update' : 'stock/create',
      clientId: client.id,
      item,
      actor: operator?.name || client.ownerName,
    });
    setDraft(draftFromItem(item));
    setError('');
    toast(
      draft.id
        ? `“${item.name}” is saved. Existing vouchers keep the description and rate they carried.`
        : `“${item.name}” is in the item master and ready to pick on a voucher.`,
      'success',
    );
    const returnTo = handoff.current;
    if (returnTo) {
      settleMasterHandoff(returnTo, { id: item.id, name: item.name });
      handoffSettled.current = true;
      setDraft(null);
      navigate({ area: 'erp', erpScreen: returnTo.screen });
    }
  };

  const quit = () => {
    setDraft(null);
    setError('');
    setPanel(null);
  };

  const onImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      toast('Use a PNG, JPG or WebP image for the item.', 'error');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast(`The item image must be ${Math.round(MAX_IMAGE_BYTES / 1024)} KB or smaller.`, 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(dataUrl)) {
        toast('That file could not be read as an image.', 'error');
        return;
      }
      patch({ image: dataUrl });
      toast('Image added to the draft — Save to keep it.', 'default');
    };
    reader.readAsDataURL(file);
  };

  const validateHsn = () => {
    if (!draft) return;
    const problem = hsnError(draft.hsn);
    toast(problem ?? `HSN / SAC ${draft.hsn.trim()} looks valid.`, problem ? 'error' : 'success');
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Masters · Add Item Master · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Item master</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            The full BUSY item record: units, prices, tax, packaging, discounts, options and
            the description a voucher line carries. Picking an item on a voucher fills its
            description, HSN, unit, price and GST rate.
          </p>
        </div>
        <Button onClick={startNew} disabled={!canManage}>
          <Plus className="mr-1 size-4" aria-hidden />
          New item
        </Button>
      </header>

      <div className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex items-center gap-2">
            <Search className="size-4 text-muted-foreground" aria-hidden />
            <Input
              aria-label="Search items"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name, alias, group, SKU or HSN"
              className="h-8 w-72 text-xs"
            />
          </div>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            {rows.length} of {dataset.stockItems.length} items
          </p>
        </div>
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>Item</Th>
              <Th>Group</Th>
              <Th>HSN / SAC</Th>
              <Th>Unit</Th>
              <Th align="right">Opening qty</Th>
              <Th align="right">Sales price</Th>
              <Th align="right">Purchase price</Th>
              <Th align="right">Action</Th>
            </tr>
          </THead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <Td colSpan={8} className="text-center text-muted-foreground">
                  {dataset.stockItems.length
                    ? 'No item matches that search.'
                    : 'No stock items yet — press New item to add the first one.'}
                </Td>
              </tr>
            ) : (
              rows.map((item) => (
                <Tr key={item.id} className={draft?.id === item.id ? 'bg-muted/60' : undefined}>
                  <Td>
                    <p className="text-xs font-medium">{item.name}</p>
                    <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                      {item.sku}
                      {item.alias ? ` · ${item.alias}` : ''}
                      {item.description ? ' · described' : ''}
                    </p>
                  </Td>
                  <Td className="text-xs">{item.itemGroup || '—'}</Td>
                  <Td mono className="text-xs">
                    {item.hsn}
                  </Td>
                  <Td className="text-xs">{item.unit}</Td>
                  <Td align="right" mono className="text-xs">
                    {item.openingQty}
                  </Td>
                  <Td align="right" mono className="text-xs">
                    {item.salesPrice !== undefined ? formatINRDecimal(item.salesPrice) : '—'}
                  </Td>
                  <Td align="right" mono className="text-xs">
                    {item.purchasePrice !== undefined ? formatINRDecimal(item.purchasePrice) : '—'}
                  </Td>
                  <Td align="right">
                    <Button variant="ghost" size="sm" onClick={() => openItem(item)}>
                      Alter
                    </Button>
                  </Td>
                </Tr>
              ))
            )}
          </tbody>
        </Table>
      </div>

      {draft ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-card px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                {draft.id ? 'Alter item' : 'New item'}
              </p>
              <Button variant="ghost" size="sm" onClick={() => setPanel(panel === 'notes' ? null : 'notes')}>
                Notes
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPanel(panel === 'optional' ? null : 'optional')}
              >
                Opt. Fields
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPanel(panel === 'aliases' ? null : 'aliases')}
              >
                Multiple Alias
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPanel(panel === 'image' ? null : 'image')}
              >
                Item Image
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={quit}>
                <X className="mr-1 size-3.5" aria-hidden />
                Quit
              </Button>
              <Button size="sm" onClick={save} disabled={!canManage}>
                <Check className="mr-1 size-3.5" aria-hidden />
                Save
              </Button>
            </div>
          </div>

          {error ? (
            <p role="alert" className="rounded-sm border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          {panel === 'notes' ? (
            <Section title="Notes" note="Internal notes about this item; never printed on a voucher.">
              <textarea
                id="item-notes"
                value={draft.notes}
                onChange={(event) => patch({ notes: event.target.value })}
                rows={3}
                className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none"
              />
            </Section>
          ) : null}

          {panel === 'optional' ? (
            <Section title="Optional fields" note="Your own labels and values, stored with the item.">
              <div className="space-y-2">
                {draft.optionalFields.map((row, index) => (
                  <div key={index} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <Input
                      aria-label={`Optional field ${index + 1} label`}
                      value={row.label}
                      placeholder="Label"
                      onChange={(event) =>
                        patch({
                          optionalFields: draft.optionalFields.map((entry, position) =>
                            position === index ? { ...entry, label: event.target.value } : entry,
                          ),
                        })
                      }
                    />
                    <Input
                      aria-label={`Optional field ${index + 1} value`}
                      value={row.value}
                      placeholder="Value"
                      onChange={(event) =>
                        patch({
                          optionalFields: draft.optionalFields.map((entry, position) =>
                            position === index ? { ...entry, value: event.target.value } : entry,
                          ),
                        })
                      }
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove optional field ${index + 1}`}
                      onClick={() =>
                        patch({ optionalFields: draft.optionalFields.filter((_, position) => position !== index) })
                      }
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    patch({ optionalFields: [...draft.optionalFields, { label: '', value: '' }] })
                  }
                >
                  <Plus className="mr-1 size-3.5" aria-hidden />
                  Add field
                </Button>
              </div>
            </Section>
          ) : null}

          {panel === 'aliases' ? (
            <Section title="Multiple alias" note="Separate names with commas; a voucher search finds the item by any of them.">
              <Input
                id="item-aliases"
                value={draft.aliasesText}
                onChange={(event) => patch({ aliasesText: event.target.value })}
                placeholder="Greige cloth, Grey fabric, Lot fabric"
              />
            </Section>
          ) : null}

          {panel === 'image' ? (
            <Section title="Item image" note={`PNG, JPG or WebP up to ${Math.round(MAX_IMAGE_BYTES / 1024)} KB.`}>
              <div className="flex flex-wrap items-center gap-3">
                {draft.image ? (
                  <img src={draft.image} alt="Item" className="h-20 w-20 rounded-sm border border-border object-contain" />
                ) : (
                  <div className="flex h-20 w-20 items-center justify-center rounded-sm border border-dashed border-border text-muted-foreground">
                    <Package className="size-6" aria-hidden />
                  </div>
                )}
                <label
                  htmlFor="item-image-file"
                  className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-sm border border-border bg-card px-3 text-xs transition-colors hover:bg-muted"
                >
                  <ImagePlus className="size-3.5" aria-hidden />
                  {draft.image ? 'Replace image' : 'Upload image'}
                </label>
                <input
                  id="item-image-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={onImage}
                />
                {draft.image ? (
                  <Button variant="ghost" size="sm" onClick={() => patch({ image: '' })}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </Section>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="space-y-4">
              <Section title="General">
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    id="item-name"
                    label="Name *"
                    value={draft.name}
                    onChange={(value) => patch({ name: value })}
                    placeholder="Cotton greige fabric"
                  />
                  <TextField
                    id="item-alias"
                    label="Alias"
                    value={draft.alias}
                    onChange={(value) => patch({ alias: value })}
                    placeholder="Grey cloth"
                  />
                  <TextField
                    id="item-print-name"
                    label="Print name"
                    value={draft.printName}
                    onChange={(value) => patch({ printName: value })}
                    hint="Blank prints the name."
                  />
                  <Field
                    label="Group"
                    htmlFor="item-group"
                    hint="Pick an existing group or create a new one."
                  >
                    <CreatableSelect
                      id="item-group"
                      value={draft.itemGroup}
                      onChange={(value) => patch({ itemGroup: value })}
                      options={[
                        { value: '', label: '— no group —' },
                        ...groups.map((group) => ({ value: group, label: group })),
                      ]}
                      createLabel="+ Create new group…"
                      create={{
                        title: 'Create item group',
                        nameLabel: 'Group name',
                        namePlaceholder: 'Accessories',
                        existingNames: groups,
                        onCreate: ({ name }) => {
                          dispatch({
                            type: 'master/add',
                            clientId: client.id,
                            kind: 'itemGroup',
                            name,
                            actor: operator?.name || client.ownerName,
                          });
                          return { value: name };
                        },
                      }}
                    />
                  </Field>
                  <TextField
                    id="item-sku"
                    label="SKU / code"
                    value={draft.sku}
                    onChange={(value) => patch({ sku: value })}
                    mono
                    hint="Blank derives it from the name."
                  />
                </div>
              </Section>

              <Section title="Main unit details">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Unit" htmlFor="item-unit">
                    <CreatableSelect
                      id="item-unit"
                      value={draft.unit}
                      onChange={(value) => patch({ unit: value })}
                      options={unitNames.map((unit) => ({ value: unit, label: unit }))}
                      createLabel="+ Create new unit…"
                      create={{
                        title: 'Create unit of measure',
                        description:
                          'The GST code is what GSTR-1 and the HSN summary print for this unit.',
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
                            actor: operator?.name || client.ownerName,
                          });
                          return { value: name };
                        },
                      }}
                    />
                  </Field>
                  <Field label="Godown" htmlFor="item-godown">
                    <CreatableSelect
                      id="item-godown"
                      value={draft.godown}
                      onChange={(value) => patch({ godown: value })}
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
                            actor: operator?.name || client.ownerName,
                          });
                          return { value: name };
                        },
                      }}
                    />
                  </Field>
                  <NumberField
                    id="item-opening-qty"
                    label="Opening stock qty"
                    value={draft.openingQty}
                    onChange={(value) => patch({ openingQty: value })}
                  />
                  <NumberField
                    id="item-opening-rate"
                    label="Opening rate"
                    value={draft.openingRate}
                    onChange={(value) => patch({ openingRate: value })}
                    hint="Rate is the cost per unit; value below is what the books open at."
                  />
                  <NumberField
                    id="item-opening-value"
                    label="Opening stock value"
                    value={draft.openingValue}
                    onChange={(value) => patch({ openingValue: value })}
                  />
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <CheckField
                    id="item-set-critical-level"
                    label="Set critical level"
                    checked={draft.setCriticalLevel}
                    onChange={(checked) => patch({ setCriticalLevel: checked })}
                  />
                  <NumberField
                    id="item-reorder-level"
                    label="Critical level (qty)"
                    value={draft.reorderLevel}
                    onChange={(value) => patch({ reorderLevel: value })}
                    className="w-40"
                  />
                </div>
              </Section>

              <Section title="Tax">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Tax category" htmlFor="item-tax-category">
                    <CreatableSelect
                      id="item-tax-category"
                      value={draft.taxCategory}
                      onChange={(value) => patch({ taxCategory: value })}
                      options={[
                        { value: '', label: '— no category —' },
                        ...taxCategories.map((category) => ({
                          value: category,
                          label: category,
                        })),
                      ]}
                      createLabel="+ Create new tax category…"
                      create={{
                        title: 'Create tax category',
                        nameLabel: 'Tax category',
                        namePlaceholder: 'GST 18% · services',
                        existingNames: taxCategories,
                        onCreate: ({ name }) => {
                          dispatch({
                            type: 'master/add',
                            clientId: client.id,
                            kind: 'taxCategory',
                            name,
                            actor: operator?.name || client.ownerName,
                          });
                          return { value: name };
                        },
                      }}
                    />
                  </Field>
                  <Field label="GST rate" htmlFor="item-gst-rate">
                    <Select
                      id="item-gst-rate"
                      value={draft.gstRate}
                      onChange={(event) => patch({ gstRate: event.target.value })}
                    >
                      {GST_RATES.map((rate) => (
                        <option key={rate} value={String(rate)}>
                          {rate}%
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="GST category" htmlFor="item-gst-category">
                    <Select
                      id="item-gst-category"
                      value={draft.gstCategory}
                      onChange={(event) =>
                        patch({ gstCategory: event.target.value as 'HSN' | 'SAC' })
                      }
                    >
                      <option value="HSN">HSN — goods</option>
                      <option value="SAC">SAC — services</option>
                    </Select>
                  </Field>
                  <div className="sm:col-span-2">
                    <Field
                      label={draft.gstCategory === 'SAC' ? 'SAC code' : 'HSN code'}
                      htmlFor="item-hsn"
                      hint="4, 6 or 8 digits. Lookup suggests the common codes; Validate checks the format offline."
                      error={hsnError(draft.hsn) ?? undefined}
                    >
                      <div className="flex flex-wrap gap-2">
                        <Input
                          id="item-hsn"
                          value={draft.hsn}
                          onChange={(event) => patch({ hsn: event.target.value.replace(/[^\d]/g, '') })}
                          className="w-40 font-mono"
                          placeholder={draft.gstCategory === 'SAC' ? '9983' : '5208'}
                        />
                        <Button variant="secondary" size="sm" onClick={() => setHsnOpen((open) => !open)}>
                          <Search className="mr-1 size-3.5" aria-hidden />
                          Look up
                        </Button>
                        <Button variant="secondary" size="sm" onClick={validateHsn}>
                          Validate
                        </Button>
                      </div>
                    </Field>
                    {hsnOpen ? (
                      <ul className="mt-2 divide-y divide-border rounded-sm border border-border">
                        {lookupHsn(draft.hsn).map((row) => (
                          <li key={row.code}>
                            <button
                              type="button"
                              onClick={() => {
                                patch({ hsn: row.code });
                                setHsnOpen(false);
                              }}
                              className="flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors hover:bg-muted"
                            >
                              <span className="font-mono">{row.code}</span>
                              <span className="text-muted-foreground">{row.label}</span>
                            </button>
                          </li>
                        ))}
                        {lookupHsn(draft.hsn).length === 0 ? (
                          <li className="px-3 py-2 text-xs text-muted-foreground">
                            Nothing on the offline shelf matches that. Type the code or validate it.
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                </div>
              </Section>

              <Section title="Item price info">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label="Sales price applied on"
                    htmlFor="item-sales-price-list"
                    hint="The price list a sale starts from."
                  >
                    <CreatableSelect
                      id="item-sales-price-list"
                      value={draft.salesPriceList}
                      onChange={(value) => patch({ salesPriceList: value })}
                      options={[
                        { value: '', label: '— no price list —' },
                        ...priceLists.map((list) => ({ value: list, label: list })),
                      ]}
                      createLabel="+ Create new price list…"
                      create={{
                        title: 'Create price list',
                        nameLabel: 'Price list name',
                        namePlaceholder: 'Project rates',
                        existingNames: priceLists,
                        onCreate: ({ name }) => {
                          dispatch({
                            type: 'master/add',
                            clientId: client.id,
                            kind: 'priceList',
                            name,
                            actor: operator?.name || client.ownerName,
                          });
                          return { value: name };
                        },
                      }}
                    />
                  </Field>
                  <NumberField
                    id="item-sales-price"
                    label="Sales price"
                    value={draft.salesPrice}
                    onChange={(value) => patch({ salesPrice: value })}
                  />
                  <NumberField
                    id="item-purchase-price"
                    label="Purchase price"
                    value={draft.purchasePrice}
                    onChange={(value) => patch({ purchasePrice: value })}
                  />
                  <NumberField
                    id="item-mrp"
                    label="M.R.P."
                    value={draft.mrp}
                    onChange={(value) => patch({ mrp: value })}
                  />
                  <NumberField
                    id="item-min-sales-price"
                    label="Min sales price (excl. taxes)"
                    value={draft.minSalesPrice}
                    onChange={(value) => patch({ minSalesPrice: value })}
                  />
                  <NumberField
                    id="item-self-value-price"
                    label="Self-value price"
                    value={draft.selfValuePrice}
                    onChange={(value) => patch({ selfValuePrice: value })}
                  />
                </div>
              </Section>

              <Section title="Packaging unit details">
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    id="item-packaging-unit"
                    label="Packaging unit"
                    value={draft.packagingUnit}
                    onChange={(value) => patch({ packagingUnit: value })}
                    placeholder="Box"
                  />
                  <NumberField
                    id="item-conversion-factor"
                    label="Conversion factor"
                    value={draft.conversionFactor}
                    onChange={(value) => patch({ conversionFactor: value })}
                    hint="How many stock units one package holds."
                  />
                  <NumberField
                    id="item-packaging-sales-price"
                    label="Packaging sales price"
                    value={draft.packagingSalesPrice}
                    onChange={(value) => patch({ packagingSalesPrice: value })}
                  />
                  <NumberField
                    id="item-packaging-purchase-price"
                    label="Packaging purchase price"
                    value={draft.packagingPurchasePrice}
                    onChange={(value) => patch({ packagingPurchasePrice: value })}
                  />
                </div>
                <div className="flex flex-wrap gap-4">
                  <CheckField
                    id="item-default-sales-unit"
                    label="Default unit for sales (packaging)"
                    checked={draft.defaultSalesUnit}
                    onChange={(checked) => patch({ defaultSalesUnit: checked })}
                  />
                  <CheckField
                    id="item-default-purchase-unit"
                    label="Default unit for purchase (packaging)"
                    checked={draft.defaultPurchaseUnit}
                    onChange={(checked) => patch({ defaultPurchaseUnit: checked })}
                  />
                </div>
              </Section>
            </div>

            <div className="space-y-4">
              <Section title="Price tax and accounts">
                <div className="grid gap-2 sm:grid-cols-2">
                  <CheckField
                    id="item-tax-inclusive-sale"
                    label="Tax inclusive sale price"
                    checked={draft.taxInclusiveSale}
                    onChange={(checked) => patch({ taxInclusiveSale: checked })}
                  />
                  <CheckField
                    id="item-tax-inclusive-purchase"
                    label="Tax inclusive purchase price"
                    checked={draft.taxInclusivePurchase}
                    onChange={(checked) => patch({ taxInclusivePurchase: checked })}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    id="item-sales-account"
                    label="Specify sales A/c"
                    value={draft.salesAccount}
                    onChange={(value) => patch({ salesAccount: value })}
                    placeholder="Not reqd."
                  />
                  <TextField
                    id="item-purchase-account"
                    label="Specify purchase A/c"
                    value={draft.purchaseAccount}
                    onChange={(value) => patch({ purchaseAccount: value })}
                    placeholder="Not reqd."
                  />
                </div>
              </Section>

              <Section title="Discount & markup">
                <div className="grid gap-3 sm:grid-cols-2">
                  <NumberField
                    id="item-sale-discount"
                    label="Sale discount %"
                    value={draft.saleDiscount}
                    onChange={(value) => patch({ saleDiscount: value })}
                  />
                  <NumberField
                    id="item-purchase-discount"
                    label="Purchase discount %"
                    value={draft.purchaseDiscount}
                    onChange={(value) => patch({ purchaseDiscount: value })}
                  />
                  <NumberField
                    id="item-sale-markup"
                    label="Sale markup %"
                    value={draft.saleMarkup}
                    onChange={(value) => patch({ saleMarkup: value })}
                  />
                  <NumberField
                    id="item-purchase-markup"
                    label="Purchase markup %"
                    value={draft.purchaseMarkup}
                    onChange={(value) => patch({ purchaseMarkup: value })}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <CheckField
                    id="item-sale-discount-compound"
                    label="Sale discount is compound"
                    checked={draft.saleDiscountCompound}
                    onChange={(checked) => patch({ saleDiscountCompound: checked })}
                  />
                  <CheckField
                    id="item-purchase-discount-compound"
                    label="Purchase discount is compound"
                    checked={draft.purchaseDiscountCompound}
                    onChange={(checked) => patch({ purchaseDiscountCompound: checked })}
                  />
                  <CheckField
                    id="item-specify-sale-discount"
                    label="Specify sales discount structure"
                    checked={draft.specifySaleDiscountStructure}
                    onChange={(checked) => patch({ specifySaleDiscountStructure: checked })}
                  />
                  <CheckField
                    id="item-specify-purchase-discount"
                    label="Specify purchase discount structure"
                    checked={draft.specifyPurchaseDiscountStructure}
                    onChange={(checked) => patch({ specifyPurchaseDiscountStructure: checked })}
                  />
                  <CheckField
                    id="item-sale-markup-compound"
                    label="Sale markup is compound"
                    checked={draft.saleMarkupCompound}
                    onChange={(checked) => patch({ saleMarkupCompound: checked })}
                  />
                  <CheckField
                    id="item-purchase-markup-compound"
                    label="Purchase markup is compound"
                    checked={draft.purchaseMarkupCompound}
                    onChange={(checked) => patch({ purchaseMarkupCompound: checked })}
                  />
                  <CheckField
                    id="item-specify-sale-markup"
                    label="Specify sales markup structure"
                    checked={draft.specifySaleMarkupStructure}
                    onChange={(checked) => patch({ specifySaleMarkupStructure: checked })}
                  />
                  <CheckField
                    id="item-specify-purchase-markup"
                    label="Specify purchase markup structure"
                    checked={draft.specifyPurchaseMarkupStructure}
                    onChange={(checked) => patch({ specifyPurchaseMarkupStructure: checked })}
                  />
                </div>
              </Section>

              <Section
                title="Item description (optional)"
                note="Multi-line — printed under the item name on the voucher line and invoice when filled."
              >
                <textarea
                  id="item-description"
                  value={draft.description}
                  onChange={(event) => patch({ description: event.target.value })}
                  rows={3}
                  placeholder="40s combed cotton, 63 inch width, dyed lot 22-B"
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none"
                />
              </Section>

              <Section title="Options">
                <div className="grid gap-2 sm:grid-cols-2">
                  <CheckField
                    id="item-maintain-stock-balance"
                    label="Maintain stock balance"
                    checked={draft.maintainStockBalance}
                    onChange={(checked) => patch({ maintainStockBalance: checked })}
                  />
                  <CheckField
                    id="item-serial"
                    label="Serial no-wise details"
                    checked={draft.serialNoWise}
                    onChange={(checked) => patch({ serialNoWise: checked })}
                  />
                  <CheckField
                    id="item-batch"
                    label="Batch-wise details"
                    checked={draft.batchWise}
                    onChange={(checked) => patch({ batchWise: checked })}
                  />
                  <CheckField
                    id="item-parameterized"
                    label="Parameterized details"
                    checked={draft.parameterized}
                    onChange={(checked) => patch({ parameterized: checked })}
                  />
                  <CheckField
                    id="item-mrp-wise"
                    label="MRP-wise details"
                    checked={draft.mrpWise}
                    onChange={(checked) => patch({ mrpWise: checked })}
                  />
                  <CheckField
                    id="item-exp-mfg"
                    label="Exp / Mfg date required"
                    checked={draft.expMfgDateRequired}
                    onChange={(checked) => patch({ expMfgDateRequired: checked })}
                  />
                  <CheckField
                    id="item-maintain-bcn"
                    label="Maintain BCN"
                    checked={draft.maintainBcn}
                    onChange={(checked) => patch({ maintainBcn: checked })}
                  />
                  <CheckField
                    id="item-skip-gst"
                    label="Skip in GST reports"
                    checked={draft.skipInGstReports}
                    onChange={(checked) => patch({ skipInGstReports: checked })}
                  />
                  <CheckField
                    id="item-freeze-mc"
                    label="Freeze MC for item"
                    checked={draft.freezeMc}
                    onChange={(checked) => patch({ freezeMc: checked })}
                  />
                  <CheckField
                    id="item-pick-sizing"
                    label="Pick item sizing from description"
                    checked={draft.pickSizingFromDescription}
                    onChange={(checked) => patch({ pickSizingFromDescription: checked })}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <NumberField
                    id="item-expiry-days"
                    label="Expiry days"
                    value={draft.expiryDays}
                    onChange={(value) => patch({ expiryDays: value })}
                  />
                  <NumberField
                    id="item-author-count"
                    label="Total no. of authors"
                    value={draft.authorCount}
                    onChange={(value) => patch({ authorCount: value })}
                  />
                  <TextField
                    id="item-default-mc"
                    label="Specify default MC"
                    value={draft.defaultMc}
                    onChange={(value) => patch({ defaultMc: value })}
                  />
                  <TextField
                    id="item-default-vendor"
                    label="Specify default vendor"
                    value={draft.defaultVendor}
                    onChange={(value) => patch({ defaultVendor: value })}
                  />
                </div>
              </Section>

              <Section title="Extra info">
                <textarea
                  id="item-extra-info"
                  value={draft.extraInfo}
                  onChange={(event) => patch({ extraInfo: event.target.value })}
                  rows={3}
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none"
                />
              </Section>
            </div>
          </div>

          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <p className="mr-auto font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              {draft.id ? `Altering ${draft.name || 'item'}` : 'A new item'}
            </p>
            <Button variant="secondary" onClick={quit}>
              Quit
            </Button>
            <Button onClick={save} disabled={!canManage}>
              <Check className="mr-1 size-4" aria-hidden />
              Save item
            </Button>
          </footer>
        </div>
      ) : null}
    </section>
  );
}
