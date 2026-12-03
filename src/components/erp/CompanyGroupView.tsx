import { Check, Copy, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import {
  ALL_CLONE_TABLES,
  CLONE_TABLES,
  planClone,
  type CloneTable,
} from '@/lib/companyClone';
import {
  compareCompanies,
  groupCompanies,
  groupReadiness,
  consolidatedReport,
} from '@/lib/companyGroup';
import { formatDate } from '@/lib/date';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { uid } from '@/lib/id';
import type { ISODate, TenantClient } from '@/types/admin';
import type { CompanyGroup } from '@/types/state';
import { useOperator } from './OperatorContext';

/**
 * P-214 / P-215 / P-102 / P-107 — the multi-company screen.
 *
 * A CA who keeps six companies for two families has two problems that Tally answers and we
 * did not: setting up the sixth company means retyping the first company's masters, and
 * closing the group means adding six trial balances by hand while remembering which
 * receivable is really a loan to his own firm.
 *
 * So this screen reads several companies at once. The group is a saved list of members; the
 * combined trial balance, the consolidated balance sheet and the consolidated income
 * statement are all built by running the ordinary single-company maths per member and
 * merging the results, which means a figure here is the same figure the company's own
 * statement shows. Inter-company balances are matched on GSTIN and removed from both sides,
 * and where the two sides disagree the remainder is listed instead of being written off.
 *
 * The bottom panel is the other half: copying masters forward. It previews the diff — row by
 * row, what arrives and what is skipped because the target already holds it — and only the
 * Copy button writes. Opening balances and bank a/c details are dropped unless asked for by
 * name, because the new company has its own bank.
 */

const COMPARISON_MODES = [
  { key: 'pnl', label: 'Income statement' },
  { key: 'groups', label: 'Ledger groups' },
] as const;

type ComparisonMode = (typeof COMPARISON_MODES)[number]['key'];

export function CompanyGroupView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();

  const groups = state.companyGroups;
  const home = groups.find((row) => row.clientIds.includes(client.id)) ?? groups[0] ?? null;
  const [groupId, setGroupId] = useState(home?.id ?? '');
  const group = groups.find((row) => row.id === groupId) ?? home;

  const companies = useMemo(
    () => groupCompanies(state.clients, state.erpData, group?.clientIds ?? [client.id]),
    [state.clients, state.erpData, group, client.id],
  );
  const warning = groupReadiness(group, companies);

  const own = datasetFor(state, client.id);
  const report = useMemo(
    () => consolidatedReport(companies, { asOf: today, from: own.period.from, to: today }),
    [companies, today, own.period.from],
  );

  // --- group editor ---
  const [name, setName] = useState(group?.name ?? `${client.businessName} group`);
  const [members, setMembers] = useState<string[]>(group?.clientIds ?? [client.id]);
  const [note, setNote] = useState(group?.note ?? '');
  useEffect(() => {
    setName(group?.name ?? 'New group');
    setMembers(group?.clientIds ?? [client.id]);
    setNote(group?.note ?? '');
  }, [group, client.id]);

  // --- comparison ---
  const [mode, setMode] = useState<ComparisonMode>('pnl');
  const [leftId, setLeftId] = useState(companies[0]?.clientId ?? client.id);
  const [rightId, setRightId] = useState(companies[1]?.clientId ?? companies[0]?.clientId ?? client.id);
  const left = companies.find((row) => row.clientId === leftId) ?? companies[0];
  const right = companies.find((row) => row.clientId === rightId) ?? companies[1] ?? companies[0];
  const comparison = useMemo(() => {
    if (!left || !right) return null;
    const values = (clientId: string) =>
      mode === 'pnl'
        ? report.pnl.lines.map((line) => ({
            key: line.key,
            label: line.label,
            amount: line.byCompany[clientId] ?? 0,
          }))
        : report.trial.byGroup.map((row) => ({
            key: row.group,
            label: row.label,
            amount: row.credit - row.debit,
          }));
    return compareCompanies(
      { name: left.name, values: values(left.clientId) },
      { name: right.name, values: values(right.clientId) },
    );
  }, [left, right, mode, report]);

  // --- clone panel ---
  const others = state.clients.filter((row) => row.id !== client.id);
  const [sourceId, setSourceId] = useState(client.id);
  const [targetId, setTargetId] = useState(others[0]?.id ?? '');
  const [tables, setTables] = useState<CloneTable[]>(ALL_CLONE_TABLES);
  const [carryOpening, setCarryOpening] = useState(false);
  const [carryBank, setCarryBank] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const clonePlan = useMemo(() => {
    if (!sourceId || !targetId || sourceId === targetId) return null;
    return planClone(
      datasetFor(state, sourceId),
      datasetFor(state, targetId),
      tables,
      { carryOpening, carryBank },
      new Date().toISOString(),
    );
  }, [state, sourceId, targetId, tables, carryOpening, carryBank]);

  const guard = (): boolean => {
    if (can('masters.manage')) return true;
    toast(`${operator?.name ?? 'This role'} cannot change company masters, so nothing was saved.`, 'error');
    return false;
  };

  const createGroup = () => {
    if (!guard()) return;
    const fresh: CompanyGroup = {
      id: uid('cg'),
      name: name.trim() || 'New group',
      clientIds: members.length ? members : [client.id],
      note: note.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'group/save', group: fresh });
    setGroupId(fresh.id);
    toast(`“${fresh.name}” is saved with ${fresh.clientIds.length} ${fresh.clientIds.length === 1 ? 'company' : 'companies'}.`, 'success');
  };

  const saveGroup = () => {
    if (!guard() || !group) return;
    dispatch({ type: 'group/save', group: { ...group, name: name.trim() || group.name, clientIds: members, note: note.trim() || undefined } });
    toast(`“${name.trim() || group.name}” updated — ${members.length} ${members.length === 1 ? 'company reads' : 'companies read'} in the combined figures.`, 'success');
  };

  const deleteGroup = () => {
    if (!guard() || !group) return;
    if (!window.confirm(`Delete the group “${group.name}”? The companies and their books stay untouched.`)) return;
    dispatch({ type: 'group/delete', groupId: group.id });
    setGroupId('');
    toast(`“${group.name}” is no longer a group. The companies and their books are untouched.`, 'default');
  };

  const toggleMember = (clientId: string) => {
    if (!group) {
      setMembers((current) => (current.includes(clientId) ? current.filter((row) => row !== clientId) : [...current, clientId]));
      return;
    }
    if (!guard()) return;
    dispatch({ type: 'group/save', group: { ...group, clientIds: group.clientIds.includes(clientId) ? group.clientIds.filter((row) => row !== clientId) : [...group.clientIds, clientId] } });
  };

  const toggleTable = (table: CloneTable) => {
    setTables((current) => (current.includes(table) ? current.filter((row) => row !== table) : [...current, table]));
  };

  const runClone = () => {
    if (!guard() || !clonePlan || clonePlan.addTotal === 0) return;
    const sourceName = state.clients.find((row) => row.id === sourceId)?.businessName ?? 'the source';
    const targetName = state.clients.find((row) => row.id === targetId)?.businessName ?? 'the target';
    dispatch({ type: 'masters/clone', sourceId, targetId, tables, carryOpening, carryBank, actor: operator?.name || client.ownerName });
    setConfirming(false);
    toast(
      `${clonePlan.addTotal} master ${clonePlan.addTotal === 1 ? 'row' : 'rows'} copied into ${targetName} from ${sourceName}. Open ${targetName} to check the ledger names.`,
      'success',
    );
  };

  const sheet = report.sheet;
  const eliminations = report.pairs;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §23 Multi-company · P-215 / P-214 / P-102 / P-107 · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Company group</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {groups.length ? (
            <Select
              aria-label="Choose a group"
              value={group?.id ?? ''}
              onChange={(event) => setGroupId(event.target.value)}
              className="min-w-44"
            >
              {groups.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name} ({row.clientIds.length})
                </option>
              ))}
            </Select>
          ) : null}
          {group ? (
            <>
              <Button variant="ghost" onClick={saveGroup}>
                <Check className="mr-1 size-4" aria-hidden />
                Save group
              </Button>
              <Button variant="ghost" onClick={deleteGroup}>
                <Trash2 className="mr-1 size-4" aria-hidden />
                Delete
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Companies read"
          value={String(companies.length)}
          note={group ? `${group.name}` : 'no group saved — showing this company only'}
        />
        <KpiCard label="Group debit" value={formatINRDecimal(report.trial.debitTotal)} note={`credit ${formatINR(report.trial.creditTotal)}`} />
        <KpiCard
          label="Inter-company eliminated"
          value={formatINRDecimal(report.totals.receivables)}
          note={eliminations.length ? `${eliminations.length} pair${eliminations.length === 1 ? '' : 's'} inside the group` : 'no company bills another in this group'}
        />
        <KpiCard
          label="Net profit"
          value={formatINRDecimal(sheet.netProfit)}
          note={`${formatINR(report.pnl.grossRevenue)} revenue to ${formatINR(report.pnl.expenses)} expenses, ${formatDate(own.period.from)}–${formatDate(today)}`}
        />
      </div>

      {warning ? (
        <p className="flex items-start gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {warning}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <div className="space-y-4">
          <div className="rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              The group
            </p>
            <Field label="Name" htmlFor="cg-name" className="mt-2">
              <Input id="cg-name" value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field label="Note" htmlFor="cg-note" hint="what this set is for — printed on nothing, kept for the next person" className="mt-2">
              <Input id="cg-note" value={note} onChange={(event) => setNote(event.target.value)} />
            </Field>
            <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Members
            </p>
            <ul className="mt-1 divide-y divide-border">
              {state.clients.map((row) => {
                const held = members.includes(row.id);
                return (
                  <li key={row.id}>
                    <label className="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={held}
                        onChange={() => toggleMember(row.id)}
                        className="size-3.5 accent-primary"
                      />
                      <span className="min-w-0 flex-1 truncate">{row.businessName}</span>
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {row.id === client.id ? 'here' : row.gstin.slice(0, 4)}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {!group ? (
              <Button className="mt-3 w-full" onClick={createGroup}>
                <Plus className="mr-1 size-4" aria-hidden />
                Create this group
              </Button>
            ) : (
              <p className="mt-3 text-[11px] text-muted-foreground">
                Tick a company to add or drop it straight away. Use Save group after renaming it.
              </p>
            )}
          </div>

          <div className="rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Compare two companies
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Field label="First" htmlFor="cmp-left">
                <Select id="cmp-left" value={left?.clientId ?? ''} onChange={(event) => setLeftId(event.target.value)}>
                  {companies.map((row) => (
                    <option key={row.clientId} value={row.clientId}>
                      {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Against" htmlFor="cmp-right">
                <Select id="cmp-right" value={right?.clientId ?? ''} onChange={(event) => setRightId(event.target.value)}>
                  {companies.map((row) => (
                    <option key={row.clientId} value={row.clientId}>
                      {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="mt-2 flex gap-1">
              {COMPARISON_MODES.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setMode(option.key)}
                  className={cn(
                    'rounded-sm border px-2 py-1 text-[11px] transition-colors',
                    mode === option.key ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/60',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {comparison ? (
              <Table minWidth={320} className="mt-2 border border-border">
                <THead>
                  <Tr>
                    <Th>Head</Th>
                    <Th align="right">{comparison.leftName}</Th>
                    <Th align="right">{comparison.rightName}</Th>
                    <Th align="right">Move</Th>
                  </Tr>
                </THead>
                {comparison.rows.map((row) => (
                  <Tr key={row.key}>
                    <Td>{row.label}</Td>
                    <Td align="right" mono>
                      {formatINR(row.a)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.b)}
                    </Td>
                    <Td align="right" mono className={row.difference > 0 ? 'text-primary' : row.difference < 0 ? 'text-destructive' : undefined}>
                      {row.percent === null ? 'new' : `${row.difference > 0 ? '+' : ''}${row.percent}%`}
                    </Td>
                  </Tr>
                ))}
              </Table>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">Add a second company to compare.</p>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-sm border border-border bg-card">
            <p className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Combined trial balance as on {formatDate(today)}
            </p>
            <Table minWidth={620}>
              <THead>
                <Tr>
                  <Th>Group</Th>
                  <Th>Debit</Th>
                  <Th align="right">Credit</Th>
                </Tr>
              </THead>
              {report.trial.byGroup.map((row) => (
                <Tr key={row.group}>
                  <Td>
                    {row.label}
                    <span className="ml-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {report.trial.rows.filter((line) => line.group === row.group).length} heads
                    </span>
                  </Td>
                  <Td align="right" mono>
                    {row.debit ? formatINRDecimal(row.debit) : '—'}
                  </Td>
                  <Td align="right" mono>
                    {row.credit ? formatINRDecimal(row.credit) : '—'}
                  </Td>
                </Tr>
              ))}
              <Tr>
                <Td className="font-medium">Group total</Td>
                <Td align="right" mono className="font-medium">
                  {formatINRDecimal(report.trial.debitTotal)}
                </Td>
                <Td align="right" mono className="font-medium">
                  {formatINRDecimal(report.trial.creditTotal)}
                </Td>
              </Tr>
            </Table>
            <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
              {report.trial.rows.length} distinct ledgers across {report.trial.companies}{' '}
              {report.trial.companies === 1 ? 'company' : 'companies'}
              {report.trial.difference ? ` · out of balance by ${formatINRDecimal(report.trial.difference)}` : ' · debit and credit agree'}
            </p>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="rounded-sm border border-border bg-card">
              <p className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Consolidated balance sheet
              </p>
              <Table minWidth={320}>
                <THead>
                  <Tr>
                    <Th>Assets</Th>
                    <Th align="right">Amount</Th>
                  </Tr>
                </THead>
                {sheet.assets.map((line) => (
                  <Tr key={line.label}>
                    <Td>{line.label}</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(line.amount)}
                    </Td>
                  </Tr>
                ))}
                <Tr>
                  <Td className="font-medium">Total</Td>
                  <Td align="right" mono className="font-medium">
                    {formatINRDecimal(sheet.totalAssets)}
                  </Td>
                </Tr>
              </Table>
              <Table minWidth={320} className="border-t border-border">
                <THead>
                  <Tr>
                    <Th>Liabilities</Th>
                    <Th align="right">Amount</Th>
                  </Tr>
                </THead>
                {sheet.liabilities.map((line) => (
                  <Tr key={line.label}>
                    <Td>{line.label}</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(line.amount)}
                    </Td>
                  </Tr>
                ))}
                <Tr>
                  <Td className="font-medium">Total</Td>
                  <Td align="right" mono className="font-medium">
                    {formatINRDecimal(sheet.totalLiabilities)}
                  </Td>
                </Tr>
              </Table>
              {sheet.eliminatedReceivables ? (
                <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                  {formatINRDecimal(sheet.eliminatedReceivables)} of debtors and{' '}
                  {formatINRDecimal(sheet.eliminatedPayables)} of creditors removed as inter-company.
                </p>
              ) : null}
            </div>

            <div className="rounded-sm border border-border bg-card">
              <p className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Consolidated income statement
              </p>
              <Table minWidth={360}>
                <THead>
                  <Tr>
                    <Th>Head</Th>
                    {companies.map((row) => (
                      <Th key={row.clientId} align="right" className="max-w-32 truncate">
                        {row.name}
                      </Th>
                    ))}
                    <Th align="right">Group</Th>
                  </Tr>
                </THead>
                {report.pnl.lines.map((line) => (
                  <Tr key={line.key}>
                    <Td>{line.label}</Td>
                    {companies.map((row) => (
                      <Td key={row.clientId} align="right" mono>
                        {formatINR(line.byCompany[row.clientId] ?? 0)}
                      </Td>
                    ))}
                    <Td align="right" mono className="font-medium">
                      {formatINRDecimal(line.total)}
                    </Td>
                  </Tr>
                ))}
              </Table>
            </div>
          </div>

          <div className="rounded-sm border border-border bg-card">
            <p className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Inter-company eliminations
            </p>
            {eliminations.length ? (
              <Table minWidth={620}>
                <THead>
                  <Tr>
                    <Th>Owes</Th>
                    <Th>Is owed by</Th>
                    <Th align="right">Receivable</Th>
                    <Th align="right">Payable</Th>
                    <Th align="right">Eliminated</Th>
                    <Th align="right">Open item</Th>
                  </Tr>
                </THead>
                {eliminations.map((pair) => (
                  <Tr key={`${pair.payerId}-${pair.payeeId}`}>
                    <Td>{pair.payerName}</Td>
                    <Td>{pair.payeeName}</Td>
                    <Td align="right" mono>
                      {formatINR(pair.receivable)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(pair.payable)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(pair.eliminate)}
                    </Td>
                    <Td align="right" mono className={pair.unreconciled ? 'text-destructive' : undefined}>
                      {pair.unreconciled
                        ? `${formatINR(pair.unreconciled)} ${pair.unreconciledSide === 'receivable' ? 'shown as owed' : 'shown as due'}`
                        : 'agrees'}
                    </Td>
                  </Tr>
                ))}
              </Table>
            ) : (
              <p className="px-3 py-3 text-sm text-muted-foreground">
                No company in this group holds a party ledger carrying another member&rsquo;s GSTIN, so
                there is nothing to eliminate. A group company&rsquo;s own GSTIN must be saved on the
                ledger it is billed as.
              </p>
            )}
            {report.sales.length ? (
              <div className="border-t border-border px-3 py-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  Billed inside the group · {formatDate(own.period.from)}–{formatDate(today)}
                </p>
                <ul className="mt-1 space-y-1 text-xs">
                  {report.sales.map((sale) => (
                    <li key={`${sale.sellerId}-${sale.buyerId}`} className="flex justify-between gap-3">
                      <span>
                        {sale.sellerName} → {sale.buyerName}
                        <span className="ml-2 text-muted-foreground">
                          {sale.count} {sale.count === 1 ? 'bill' : 'bills'}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums">{formatINRDecimal(sale.value)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {report.notes.length ? (
              <ul className="space-y-1 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                {report.notes.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Copy masters from one company to another
            </p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <Field label="From company" htmlFor="clone-source" hint="nothing in this company is changed">
                <Select id="clone-source" value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
                  {state.clients.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.businessName}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Into company" htmlFor="clone-target" hint="only masters the target does not already hold are added">
                <Select id="clone-target" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                  <option value="">Choose a company…</option>
                  {state.clients
                    .filter((row) => row.id !== sourceId)
                    .map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.businessName}
                      </option>
                    ))}
                </Select>
              </Field>
            </div>
            <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
              {CLONE_TABLES.map((option) => {
                const picked = tables.includes(option.table);
                const line = clonePlan?.rows.find((row) => row.table === option.table);
                return (
                  <label
                    key={option.table}
                    title={option.note}
                    className={cn(
                      'flex cursor-pointer items-start gap-2 rounded-sm border px-2 py-1.5 text-xs transition-colors',
                      picked ? 'border-primary/40 bg-primary/5' : 'border-border hover:bg-muted/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={picked}
                      onChange={() => toggleTable(option.table)}
                      className="mt-0.5 size-3.5 accent-primary"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{option.label}</span>
                      <span className="block text-[11px] text-muted-foreground">{option.note}</span>
                    </span>
                    {line ? (
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        +{line.add}/{line.total}
                      </span>
                    ) : null}
                  </label>
                );
              })}
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <Switch
                checked={carryOpening}
                onCheckedChange={setCarryOpening}
                label="Carry opening balances"
                description="Ledger openings and opening stock come across too. Off means the new company starts clean, which is what a fresh FY wants."
              />
              <Switch
                checked={carryBank}
                onCheckedChange={setCarryBank}
                label="Carry bank details"
                description="Account numbers and IFSC on bank ledgers. Off, because the second company has its own a/c."
              />
            </div>
            {clonePlan ? (
              <div className="mt-3 rounded-sm border border-border bg-muted/30 px-3 py-2 text-xs">
                <p className="font-medium">
                  {clonePlan.addTotal
                    ? `${clonePlan.addTotal} ${clonePlan.addTotal === 1 ? 'row will be added' : 'rows will be added'} · ${clonePlan.skipTotal} skipped as already present`
                    : 'Nothing to add — the target already holds every master you selected.'}
                </p>
                {clonePlan.warnings.length ? (
                  <ul className="mt-1 space-y-1 text-[11px] text-muted-foreground">
                    {clonePlan.warnings.map((line) => (
                      <li key={line}>· {line}</li>
                    ))}
                  </ul>
                ) : null}
                <Button
                  className="mt-2"
                  disabled={!clonePlan.addTotal || !can('masters.manage')}
                  onClick={() => setConfirming(true)}
                >
                  <Copy className="mr-1 size-4" aria-hidden />
                  Copy masters
                </Button>
                {!can('masters.manage') ? (
                  <p className="mt-1 text-[11px] text-destructive">
                    {operator?.name ?? 'This role'} may read masters but not write them.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">
                Pick two different companies to see what a copy would carry.
              </p>
            )}
          </div>
        </div>
      </div>

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Copy masters?"
        description={`${state.clients.find((row) => row.id === sourceId)?.businessName} → ${state.clients.find((row) => row.id === targetId)?.businessName}`}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button onClick={runClone}>
              <Check className="mr-1 size-4" aria-hidden />
              Copy {clonePlan?.addTotal ?? 0} rows
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          Vouchers, orders, the audit trail and the fiscal period of{' '}
          {state.clients.find((row) => row.id === targetId)?.businessName} are not part of this. The
          copy is written once — running it again only adds masters the company still lacks.
        </p>
        <Table className="mt-3 border border-border" minWidth={360}>
          <THead>
            <Tr>
              <Th>Masters</Th>
              <Th align="right">In source</Th>
              <Th align="right">Added</Th>
              <Th align="right">Already there</Th>
            </Tr>
          </THead>
          {(clonePlan?.rows ?? []).map((line) => (
            <Tr key={line.table}>
              <Td>{line.label}</Td>
              <Td align="right" mono>
                {line.total}
              </Td>
              <Td align="right" mono className={line.add ? 'text-primary' : undefined}>
                {line.add}
              </Td>
              <Td align="right" mono>
                {line.skip}
              </Td>
            </Tr>
          ))}
        </Table>
      </Dialog>
    </section>
  );
}
