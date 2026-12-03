import { Download, Package, Plus, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { formatShortDate } from '@/lib/date';
import {
  batchSummary,
  godownSummary,
  serialRegister,
  stockSummary,
} from '@/lib/inventory';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { requestItemMaster } from '@/lib/itemMaster';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type TabId = 'stock' | 'godowns' | 'batches' | 'serials';

export function InventoryView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('stock');
  const [newGodown, setNewGodown] = useState('');

  const stockRows = useMemo(() => stockSummary(dataset), [dataset]);
  const godownRows = useMemo(() => godownSummary(dataset), [dataset]);
  const batchRows = useMemo(() => batchSummary(dataset), [dataset]);
  const serialRows = useMemo(() => serialRegister(dataset), [dataset]);

  const totalValue = useMemo(
    () => stockRows.reduce((sum, row) => sum + row.closingValue, 0),
    [stockRows],
  );
  const lowStockRows = stockRows.filter((row) => row.lowStock);
  const expiredBatches = batchRows.filter(
    (row) => row.expDate && row.expDate < today && row.closingQty > 0,
  );
  const inStockSerials = serialRows.filter((row) => row.status === 'in-stock');
  const primaryGodown = dataset.godowns.find((godown) => godown.isPrimary);

  const exportStock = () => {
    const rows: (string | number)[][] = [
      ['Nexora Books · Stock summary', client.businessName, `As of ${today}`],
      [],
      [
        'Item',
        'Godown',
        'Opening qty',
        'In qty',
        'Out qty',
        'Closing qty',
        'Avg rate',
        'Closing value',
        'Reorder level',
        'Status',
      ],
      ...stockRows.map((row) => [
        row.item.name,
        row.item.godown,
        row.openingQty,
        row.inQty,
        row.outQty,
        row.closingQty,
        row.avgRate,
        row.closingValue,
        row.item.reorderLevel,
        row.lowStock ? 'Low stock' : 'OK',
      ]),
      [],
      ['Total closing value', totalValue],
    ];
    downloadText(`nexora-stock-${today}.csv`, toCsv(rows), 'text/csv');
    toast('Stock summary CSV downloaded', 'success');
  };

  const createGodown = () => {
    const name = newGodown.trim();
    if (!name) return;
    if (dataset.godowns.some((godown) => godown.name.toLowerCase() === name.toLowerCase())) {
      toast(`${name} already exists`, 'error');
      return;
    }
    dispatch({ type: 'godown/create', clientId: client.id, name });
    toast(`Godown "${name}" created`, 'success');
    setNewGodown('');
  };

  return (
    <div className="space-y-4">
      <Tabs
        ariaLabel="Inventory sections"
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        items={[
          { id: 'stock', label: 'Stock summary', count: stockRows.length },
          { id: 'godowns', label: 'Godowns', count: godownRows.length },
          {
            id: 'batches',
            label: 'Batches',
            count: batchRows.length,
          },
          { id: 'serials', label: 'Serials', count: serialRows.length },
        ]}
      />

      {tab === 'stock' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Closing stock value"
              value={formatINR(totalValue)}
              note="Weighted-average cost"
            />
            <KpiCard
              label="Items tracked"
              value={String(stockRows.length)}
              note={`${godownRows.length} godown${godownRows.length === 1 ? '' : 's'} · primary ${primaryGodown?.name ?? 'Main godown'}`}
            />
            <KpiCard
              label="Low stock"
              value={String(lowStockRows.length)}
              note={lowStockRows.length ? 'At or below reorder level' : 'All items above reorder'}
            />
            <KpiCard
              label="Movement this period"
              value={`${stockRows.reduce((sum, row) => sum + row.inQty, 0)} / ${stockRows.reduce((sum, row) => sum + row.outQty, 0)}`}
              note="Quantity in / out"
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div>
                <h2 className="font-serif text-base">Stock summary</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Closing quantity on a moving average — sales, purchases, notes, stock journals
                  and physical stock all flow through.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    requestItemMaster({ create: true });
                    navigate({ area: 'erp', erpScreen: 'items' });
                  }}
                >
                  <Package className="size-3.5" />
                  Item master
                </Button>
                <Button variant="secondary" size="sm" onClick={exportStock}>
                  <Download className="size-3.5" />
                  Export CSV
                </Button>
              </div>
            </div>
            <Table minWidth={980}>
              <THead>
                <tr>
                  <Th>Item</Th>
                  <Th>Godown</Th>
                  <Th align="right">Opening</Th>
                  <Th align="right">In</Th>
                  <Th align="right">Out</Th>
                  <Th align="right">Closing</Th>
                  <Th align="right">Avg rate</Th>
                  <Th align="right">Value</Th>
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                {stockRows.length === 0 ? (
                  <tr>
                    <Td colSpan={9} className="text-center text-muted-foreground">
                      No stock items yet — create them under Masters · Items.
                    </Td>
                  </tr>
                ) : (
                  stockRows.map((row) => (
                    <Tr key={row.item.id}>
                      <Td>
                        <button
                          type="button"
                          onClick={() => {
                            requestItemMaster({ id: row.item.id });
                            navigate({ area: 'erp', erpScreen: 'items' });
                          }}
                          className="text-left text-xs transition-colors hover:text-primary hover:underline"
                        >
                          {row.item.name}
                        </button>
                        <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                          {row.item.unit}
                          {row.item.batchTracking ? ' · batch' : ''}
                          {row.item.serialTracking ? ' · serial' : ''}
                        </p>
                      </Td>
                      <Td>
                        <p className="text-xs">{row.item.godown || 'Main godown'}</p>
                      </Td>
                      <Td align="right" mono>
                        {row.openingQty}
                      </Td>
                      <Td align="right" mono className="text-brand-green">
                        {row.inQty || ''}
                      </Td>
                      <Td align="right" mono className="text-brand-red">
                        {row.outQty || ''}
                      </Td>
                      <Td align="right" mono className="font-medium">
                        {row.closingQty}
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(row.avgRate)}
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(row.closingValue)}
                      </Td>
                      <Td>
                        {row.lowStock ? (
                          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-brand-amber">
                            Reorder
                          </span>
                        ) : (
                          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                            OK
                          </span>
                        )}
                      </Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>
          </section>
        </div>
      ) : null}

      {tab === 'godowns' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Godowns"
              value={String(godownRows.length)}
              note={primaryGodown ? `Primary: ${primaryGodown.name}` : 'No primary set'}
            />
            <KpiCard
              label="Total quantity"
              value={String(godownRows.reduce((sum, row) => sum + row.closingQty, 0))}
              note="Across all godowns"
            />
            <KpiCard
              label="Total value"
              value={formatINR(totalValue)}
              note="Item avg rate × godown qty"
            />
            <KpiCard
              label="Largest godown"
              value={
                godownRows.slice().sort((a, b) => b.closingQty - a.closingQty)[0]?.godown ?? '—'
              }
              note={`${godownRows.slice().sort((a, b) => b.closingQty - a.closingQty)[0]?.closingQty ?? 0} qty on hand`}
            />
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="grid gap-2 px-4 py-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  New godown
                </span>
                <Input
                  value={newGodown}
                  onChange={(event) => setNewGodown(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') createGodown();
                  }}
                  placeholder="e.g. Transit godown"
                  className="mt-1"
                />
              </label>
              <Button size="sm" disabled={!newGodown.trim()} onClick={createGodown}>
                <Plus className="size-3.5" />
                Create
              </Button>
            </div>
          </section>

          <Table minWidth={860}>
            <THead>
              <tr>
                <Th>Godown</Th>
                <Th align="right">Opening</Th>
                <Th align="right">In</Th>
                <Th align="right">Out</Th>
                <Th align="right">Closing qty</Th>
                <Th align="right">Closing value</Th>
                <Th align="right">Items</Th>
                <Th align="right">Actions</Th>
              </tr>
            </THead>
            <tbody>
              {godownRows.length === 0 ? (
                <tr>
                  <Td colSpan={8} className="text-center text-muted-foreground">
                    No godowns — create one above.
                  </Td>
                </tr>
              ) : (
                godownRows.map((row) => {
                  const master = dataset.godowns.find(
                    (godown) => godown.name === row.godown,
                  );
                  const isPrimary = master?.isPrimary ?? master?.name === 'Main godown';
                  return (
                    <Tr key={row.godown}>
                      <Td>
                        <p className="flex items-center gap-2 text-xs">
                          {row.godown}
                          {isPrimary ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.12em] text-primary">
                              <Star className="size-3" />
                              Primary
                            </span>
                          ) : null}
                        </p>
                      </Td>
                      <Td align="right" mono>
                        {row.openingQty}
                      </Td>
                      <Td align="right" mono className="text-brand-green">
                        {row.inQty || ''}
                      </Td>
                      <Td align="right" mono className="text-brand-red">
                        {row.outQty || ''}
                      </Td>
                      <Td align="right" mono className="font-medium">
                        {row.closingQty}
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(row.closingValue)}
                      </Td>
                      <Td align="right" mono>
                        {row.items}
                      </Td>
                      <Td align="right">
                        {!isPrimary && master ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              dispatch({
                                type: 'godown/setPrimary',
                                clientId: client.id,
                                godownId: master.id,
                              });
                              toast(`${row.godown} is now the primary godown`, 'success');
                            }}
                          >
                            <Star className="size-3.5" />
                            Set primary
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </Td>
                    </Tr>
                  );
                })
              )}
            </tbody>
          </Table>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Godown value values each location at the item's weighted-average rate · demo only
          </p>
        </div>
      ) : null}

      {tab === 'batches' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Batches" value={String(batchRows.length)} note="Received or issued" />
            <KpiCard
              label="Quantity on hand"
              value={String(batchRows.reduce((sum, row) => sum + row.closingQty, 0))}
              note="Sum of closing batch qty"
            />
            <KpiCard
              label="Expired batches"
              value={String(expiredBatches.length)}
              note={
                expiredBatches.length
                  ? `${expiredBatches.map((row) => row.batchNumber).slice(0, 3).join(', ')} past expiry`
                  : 'Nothing past expiry'
              }
            />
            <KpiCard
              label="Batch-tracked items"
              value={String(dataset.stockItems.filter((item) => item.batchTracking).length)}
              note="Enabled in Masters · Items"
            />
          </section>

          <Table minWidth={760}>
            <THead>
              <tr>
                <Th>Item</Th>
                <Th>Batch</Th>
                <Th>Expiry</Th>
                <Th align="right">In</Th>
                <Th align="right">Out</Th>
                <Th align="right">Closing</Th>
              </tr>
            </THead>
            <tbody>
              {batchRows.length === 0 ? (
                <tr>
                  <Td colSpan={6} className="text-center text-muted-foreground">
                    No batches yet — enable batch tracking on an item, then enter a batch number
                    on its vouchers.
                  </Td>
                </tr>
              ) : (
                batchRows.map((row) => {
                  const expired =
                    row.expDate && row.expDate < today && row.closingQty > 0;
                  return (
                    <Tr key={`${row.itemId}-${row.batchNumber}`}>
                      <Td>
                        <p className="text-xs">{row.itemName}</p>
                      </Td>
                      <Td mono>{row.batchNumber}</Td>
                      <Td mono className={cn(expired && 'text-brand-red')}>
                        {row.expDate ? formatShortDate(row.expDate) : '—'}
                        {expired ? ' · expired' : ''}
                      </Td>
                      <Td align="right" mono className="text-brand-green">
                        {row.inQty || ''}
                      </Td>
                      <Td align="right" mono className="text-brand-red">
                        {row.outQty || ''}
                      </Td>
                      <Td align="right" mono className="font-medium">
                        {row.closingQty}
                      </Td>
                    </Tr>
                  );
                })
              )}
            </tbody>
          </Table>
        </div>
      ) : null}

      {tab === 'serials' ? (
        <div className="space-y-4">
          <section className="grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Serials tracked"
              value={String(serialRows.length)}
              note="Unique serial numbers seen"
            />
            <KpiCard
              label="In stock"
              value={String(inStockSerials.length)}
              note="Last movement was a receipt"
            />
            <KpiCard
              label="Sold / issued"
              value={String(serialRows.length - inStockSerials.length)}
              note="Last movement was a sale or issue"
            />
            <KpiCard
              label="Serial-tracked items"
              value={String(dataset.stockItems.filter((item) => item.serialTracking).length)}
              note="Enabled in Masters · Items"
            />
          </section>

          <Table minWidth={760}>
            <THead>
              <tr>
                <Th>Serial</Th>
                <Th>Item</Th>
                <Th>Status</Th>
                <Th>Last voucher</Th>
                <Th>Date</Th>
              </tr>
            </THead>
            <tbody>
              {serialRows.length === 0 ? (
                <tr>
                  <Td colSpan={5} className="text-center text-muted-foreground">
                    No serials yet — enable serial tracking on an item, then list serials
                    comma-separated on its vouchers.
                  </Td>
                </tr>
              ) : (
                serialRows.map((row) => (
                  <Tr key={row.serial}>
                    <Td mono>{row.serial}</Td>
                    <Td>
                      <p className="text-xs">{row.itemName}</p>
                    </Td>
                    <Td>
                      <span
                        className={cn(
                          'font-mono text-[10px] uppercase tracking-[0.12em]',
                          row.status === 'in-stock' ? 'text-brand-green' : 'text-brand-amber',
                        )}
                      >
                        {row.status === 'in-stock' ? 'In stock' : 'Sold'}
                      </span>
                    </Td>
                    <Td mono>{row.voucherNumber}</Td>
                    <Td mono>{formatShortDate(row.date)}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}
