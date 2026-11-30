import { MessageCircle, Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Button, buttonClasses } from '@/components/ui/Button';
import type { ISODate, TenantClient } from '@/types/admin';
import type { LedgerGroup } from '@/types/erp';
import { formatDate, formatShortDate } from '@/lib/date';
import { ERP_FILTER_EVENT, LEDGER_GROUPS, LEDGER_GROUP_LABEL } from '@/lib/constants';
import { accountBalances } from '@/lib/accounts';
import { partyPhone, waShareLink } from '@/lib/whatsapp';
import { formatINR, round2 } from '@/lib/money';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type GroupFilter = 'all' | LedgerGroup;

function balanceLabel(value: number): string {
  if (!value) return '—';
  return value < 0 ? `Cr ${formatINR(Math.abs(value))}` : `Dr ${formatINR(value)}`;
}

/** The statement a customer or partner receives: opening, movement and closing. */
function ledgerMessage(account: {
  name: string;
  opening: number;
  debit: number;
  credit: number;
  net: number;
}, business = '', period = ''): string {
  const lines = [
    `${business ? `${business} · ` : ''}Ledger statement${period ? ` (${period})` : ''}`,
    account.name,
    `Opening ${balanceLabel(account.opening)}`,
    `Debit ${formatINR(account.debit)} · Credit ${formatINR(account.credit)}`,
    `Closing ${balanceLabel(account.net)}`,
  ];
  return lines.join('\n');
}

export function Ledgers({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dataset = datasetFor(state, client.id);

  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<GroupFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusFilter = () => searchRef.current?.focus();
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    return () => window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
  }, []);

  const accounts = useMemo(
    () => accountBalances(dataset, { from: dataset.period.from, to: today }),
    [dataset, today],
  );

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return accounts.filter((account) => {
      if (group !== 'all' && account.group !== group) return false;
      if (!needle) return true;
      return (
        account.name.toLowerCase().includes(needle) ||
        LEDGER_GROUP_LABEL[account.group].toLowerCase().includes(needle)
      );
    });
  }, [accounts, query, group]);

  const debitTotal = round2(rows.reduce((sum, account) => sum + account.debit, 0));
  const creditTotal = round2(rows.reduce((sum, account) => sum + account.credit, 0));
  const netTotal = round2(
    accounts.reduce((sum, account) => sum + account.net, 0),
  );
  const difference = round2(Math.abs(netTotal));

  const selected = selectedKey
    ? accounts.find((account) => account.key === selectedKey) ?? null
    : null;
  const entries = selected
    ? dataset.ledgers
        .filter((entry) => entry.ledgerName.trim().toLowerCase() === selected.key)
        .filter((entry) => entry.date >= dataset.period.from && entry.date <= today)
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
    : [];

  const groupsInUse = LEDGER_GROUPS.filter((entry) =>
    accounts.some((account) => account.group === entry),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search ledgers or groups"
            aria-label="Search ledgers"
            className="pl-9"
          />
        </div>
        <Select
          value={group}
          onChange={(event) => setGroup(event.target.value as GroupFilter)}
          className="h-10 w-48 text-xs"
          aria-label="Filter by ledger group"
        >
          <option value="all">All groups</option>
          {groupsInUse.map((entry) => (
            <option key={entry} value={entry}>
              {LEDGER_GROUP_LABEL[entry]}
            </option>
          ))}
        </Select>
        <a
          href="#/erp/masters"
          className={buttonClasses({ variant: 'secondary', size: 'sm' })}
        >
          <Plus className="size-3.5" />
          Create ledger
        </a>
        <p className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {rows.length} accounts · Dr {formatINR(debitTotal)} · Cr {formatINR(creditTotal)}
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="font-serif text-lg">No ledger balances match.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Clear the filters, or create a ledger master with an opening balance.
          </p>
          <a href="#/erp/masters" className={buttonClasses({ size: 'sm', className: 'mt-4' })}>
            <Plus className="size-3.5" />
            New ledger
          </a>
        </div>
      ) : (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>Ledger</Th>
              <Th>Group</Th>
              <Th align="right">Opening</Th>
              <Th align="right">Debit</Th>
              <Th align="right">Credit</Th>
              <Th align="right">Closing</Th>
            </tr>
          </THead>
          <tbody>
            {rows.map((account) => (
              <Tr key={account.key}>
                <Td>
                  <button
                    type="button"
                    onClick={() => setSelectedKey(account.key)}
                    className="text-left text-sm hover:text-primary hover:underline"
                  >
                    {account.name}
                  </button>
                  {account.isSystem ? (
                    <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                      System ledger
                    </p>
                  ) : null}
                </Td>
                <Td>
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    {LEDGER_GROUP_LABEL[account.group]}
                  </span>
                </Td>
                <Td align="right" mono>
                  {balanceLabel(account.opening)}
                </Td>
                <Td align="right" mono>
                  {formatINR(account.debit)}
                </Td>
                <Td align="right" mono>
                  {formatINR(account.credit)}
                </Td>
                <Td align="right" mono>
                  {balanceLabel(account.net)}
                </Td>
              </Tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-muted/50">
              <Td className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Visible totals
              </Td>
              <Td />
              <Td align="right" mono>
                {balanceLabel(round2(rows.reduce((sum, account) => sum + account.opening, 0)))}
              </Td>
              <Td align="right" mono className="font-medium">
                {formatINR(debitTotal)}
              </Td>
              <Td align="right" mono className="font-medium">
                {formatINR(creditTotal)}
              </Td>
              <Td align="right" mono>
                {balanceLabel(round2(rows.reduce((sum, account) => sum + account.net, 0)))}
              </Td>
            </tr>
          </tfoot>
        </Table>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          Period {formatShortDate(dataset.period.from)} – {formatShortDate(today)} · trial
          balance difference {formatINR(difference)}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Opening balances come from masters; movements are period postings.
        </p>
      </div>

      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelectedKey(null)}
        title={selected ? selected.name : 'Ledger'}
        description={
          selected
            ? `${LEDGER_GROUP_LABEL[selected.group]} · closing ${balanceLabel(selected.net)}`
            : undefined
        }
        size="lg"
        footer={
          selected ? (
            <>
              <a
                href={waShareLink(
                  partyPhone(dataset.accounts, selected.name),
                  ledgerMessage(selected, client.businessName, `${formatShortDate(dataset.period.from)} to ${formatShortDate(today)}`),
                )}
                target="_blank"
                rel="noreferrer"
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                <MessageCircle className="size-3.5" />
                WhatsApp
              </a>
              <Button variant="secondary" size="sm" onClick={() => setSelectedKey(null)}>
                Close
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setSelectedKey(null)}>
              Close
            </Button>
          )
        }
      >
        {selected ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-3 sm:grid-cols-4">
              {[
                ['Opening', balanceLabel(selected.opening)],
                ['Period debit', formatINR(selected.debit)],
                ['Period credit', formatINR(selected.credit)],
                ['Closing', balanceLabel(selected.net)],
              ].map(([label, value]) => (
                <div key={label}>
                  <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    {label}
                  </p>
                  <p className="mt-0.5 font-mono text-xs tabular-nums">{value}</p>
                </div>
              ))}
            </div>
            {entries.length === 0 ? (
              <p className="rounded-sm border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                No voucher postings in {formatDate(dataset.period.from)} –{' '}
                {formatDate(today)}. This ledger may only carry an opening balance.
              </p>
            ) : (
              <Table minWidth={620}>
                <THead>
                  <tr>
                    <Th>Date</Th>
                    <Th>Voucher</Th>
                    <Th>Narration</Th>
                    <Th align="right">Debit</Th>
                    <Th align="right">Credit</Th>
                  </tr>
                </THead>
                <tbody>
                  {entries.map((entry) => (
                    <Tr key={entry.id}>
                      <Td mono>{formatShortDate(entry.date)}</Td>
                      <Td mono>{entry.voucherNumber}</Td>
                      <Td className="max-w-[20rem]">
                        <p className="truncate text-xs text-muted-foreground" title={entry.narration}>
                          {entry.narration}
                        </p>
                      </Td>
                      <Td align="right" mono>
                        {entry.debit ? formatINR(entry.debit) : '—'}
                      </Td>
                      <Td align="right" mono>
                        {entry.credit ? formatINR(entry.credit) : '—'}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {entries.length} postings · {LEDGER_GROUP_LABEL[selected.group]}
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
