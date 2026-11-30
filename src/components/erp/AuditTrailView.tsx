import { Activity, Download, Search, ShieldCheck, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { financialYearPeriod } from '@/lib/dataset';
import { addDays, formatDateTime, formatDate, monthBounds } from '@/lib/date';
import {
  conductBandLabel,
  conductFinding,
  conductSummary,
  conductTotals,
  type ConductBand,
} from '@/lib/conduct';
import { downloadText } from '@/services/adminService';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

/**
 * P-105 — the audit trail, and the conduct summary that reads it.
 *
 * The log answers "what happened, in what order". A manager asking "who should I sit with this
 * month" needs the same rows compared person against person, which is what lib/conduct computes:
 * entries versus re-openings, self-approvals, deletions, unpostings, the reasons on file. The band
 * is a triage aid, not a verdict — one alteration of a wrongly keyed invoice is a correction, and
 * the score cannot know that. The screen says so on the page rather than leaving the number to be
 * read as a judgement.
 */

const BAND_TONE: Record<ConductBand, string> = {
  clean: 'bg-emerald-100 text-emerald-900',
  watch: 'bg-amber-100 text-amber-900',
  review: 'bg-red-100 text-red-900',
};

const SCORE_TONE = (score: number) =>
  score >= 85 ? 'text-brand-green' : score >= 70 ? 'text-amber-700' : 'text-brand-red font-semibold';

export function AuditTrailView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [query, setQuery] = useState('');
  const [action, setAction] = useState('all');
  const [actor, setActor] = useState('all');
  const [period, setPeriod] = useState<'fy' | 'quarter' | 'month'>('fy');

  const window = useMemo(() => {
    if (period === 'month') return monthBounds(today);
    if (period === 'quarter') return { from: addDays(today, -90), to: today };
    const fy = financialYearPeriod(today);
    return { from: fy.from, to: today };
  }, [period, today]);

  const conduct = useMemo(() => conductSummary(dataset, window), [dataset, window]);
  const totals = useMemo(() => conductTotals(conduct), [conduct]);

  const actions = useMemo(
    () => Array.from(new Set(dataset.audit.map((entry) => entry.action))).sort(),
    [dataset.audit],
  );
  const actors = useMemo(
    () => Array.from(new Set(dataset.audit.map((entry) => entry.actor))).sort(),
    [dataset.audit],
  );

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return dataset.audit.filter((entry) => {
      if (action !== 'all' && entry.action !== action) return false;
      if (actor !== 'all' && entry.actor !== actor) return false;
      if (!needle) return true;
      return (
        entry.action.toLowerCase().includes(needle) ||
        entry.entity.toLowerCase().includes(needle) ||
        entry.detail.toLowerCase().includes(needle) ||
        entry.actor.toLowerCase().includes(needle)
      );
    });
  }, [dataset.audit, query, action, actor]);

  const download = () => {
    const csvRows: (string | number)[][] = [
      ['Nexora Books · Audit trail', client.businessName],
      ['Exported', today],
      [],
      ['Timestamp', 'Actor', 'Action', 'Entity', 'Detail'],
      ...rows.map((entry) => [
        entry.at,
        entry.actor,
        entry.action,
        entry.entity,
        entry.detail,
      ]),
    ];
    downloadText(
      `nexora-audit-trail-${today}.csv`,
      toCsv(csvRows),
      'text/csv',
    );
    toast('Audit trail CSV downloaded', 'success');
  };

  const clear = () => {
    setQuery('');
    setAction('all');
    setActor('all');
  };

  /** Sends the log below to that person, whichever filter their name actually lives in. */
  const showLog = (name: string) => {
    if (actors.includes(name)) {
      setActor(name);
      setQuery('');
    } else {
      setActor('all');
      setQuery(name);
    }
    toast(`${name}: the log above is filtered to them.`, 'default');
  };

  const exportConduct = () => {
    downloadText(
      `nexora-conduct-${window.from}-to-${window.to}.csv`,
      toCsv([
        ['Nexora Books · Conduct summary', client.businessName],
        ['Period', `${window.from} to ${window.to}`],
        [],
        [
          'Person',
          'Entries',
          'Alterations',
          'Submissions',
          'Deletions',
          'Unpostings',
          'Reposts',
          'Approvals given',
          'Self-approvals',
          'Reasons on file',
          'Reasons missing',
          'After-hours actions',
          'Active days',
          'Alteration share %',
          'Score',
          'Band',
          'Findings',
        ],
        ...conduct.map((row) => [
          row.actor,
          row.entries,
          row.alterations,
          row.submissions,
          row.deletions,
          row.unpostings,
          row.reposts,
          row.approvalsGiven,
          row.selfApprovals,
          row.reasonsRecorded,
          row.reasonGaps,
          row.afterHours,
          row.activeDays,
          row.alterationShare,
          row.score,
          conductBandLabel(row.band),
          row.flags.join(' | '),
        ]),
      ]),
      'text/csv',
    );
    toast('Conduct summary downloaded.', 'success');
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              <ShieldCheck className="size-3" />
              Audit trail
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {dataset.audit.length} changes recorded locally · newest first · kept to 500 rows
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={download}>
            <Download className="size-3.5" />
            Export CSV
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3 px-4 py-3">
          <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search entity, action or detail"
              aria-label="Search audit trail"
              className="pl-9"
            />
          </div>
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Action
            </span>
            <Select
              value={action}
              onChange={(event) => setAction(event.target.value)}
              className="mt-1 h-9 w-44 text-xs"
              aria-label="Filter by action"
            >
              <option value="all">All actions</option>
              {actions.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              User
            </span>
            <Select
              value={actor}
              onChange={(event) => setActor(event.target.value)}
              className="mt-1 h-9 w-44 text-xs"
              aria-label="Filter by user"
            >
              <option value="all">All users</option>
              {actors.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </Select>
          </label>
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear
          </Button>
          <p className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            {rows.length} of {dataset.audit.length} entries
          </p>
        </div>
      </section>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="font-serif text-lg">No audit entries match.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Post a voucher or create a master, then check back.
          </p>
        </div>
      ) : (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>When</Th>
              <Th>User</Th>
              <Th>Action</Th>
              <Th>Entity</Th>
              <Th>Detail</Th>
            </tr>
          </THead>
          <tbody>
            {rows.map((entry) => (
              <Tr key={entry.id}>
                <Td mono>{formatDateTime(entry.at)}</Td>
                <Td>
                  <span className="text-xs">{entry.actor}</span>
                </Td>
                <Td>
                  <span className="inline-flex rounded-sm border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {entry.action}
                  </span>
                </Td>
                <Td>
                  <p className="max-w-[16rem] truncate text-xs" title={entry.entity}>
                    {entry.entity}
                  </p>
                </Td>
                <Td>
                  <p className="max-w-[22rem] truncate text-xs text-muted-foreground" title={entry.detail}>
                    {entry.detail}
                  </p>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}

      <section className="space-y-3 rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              <Activity className="size-3" />
              Conduct summary · P-105
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {formatDate(window.from)} → {formatDate(window.to)} · {totals.actors} person
              {totals.actors === 1 ? '' : 's'} active ·{' '}
              {conductBandLabel(totals.band).toLowerCase()}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={period}
              onChange={(event) => setPeriod(event.target.value as typeof period)}
              className="h-9 w-44 text-xs"
              aria-label="Conduct summary period"
            >
              <option value="fy">This financial year</option>
              <option value="quarter">Last 90 days</option>
              <option value="month">This month</option>
            </Select>
            <Button variant="secondary" size="sm" onClick={exportConduct}>
              <Download className="size-3.5" />
              Export summary
            </Button>
          </div>
        </div>

        <div className="grid gap-3 px-4 pb-3 pt-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="People in the period"
            value={String(totals.actors)}
            note={`${totals.entries} entries · ${totals.submissions} submissions`}
          />
          <KpiCard
            label="Changes to booked work"
            value={String(totals.alterations + totals.deletions + totals.unpostings)}
            note={`${totals.netChangeShare}% of everything they touched was re-opened`}
          />
          <KpiCard
            label="Self-approvals"
            value={String(totals.selfApprovals)}
            note={totals.selfApprovals ? 'the maker signed their own checker line (§17.3)' : 'every approval came from a second name'}
          />
          <KpiCard
            label="Changes with no reason"
            value={String(totals.reasonGaps)}
            note={totals.flagged ? `${totals.flagged} person${totals.flagged === 1 ? '' : 's'} with a finding` : 'each re-opening carries its explanation'}
          />
        </div>

        {conduct.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground">
            Nothing was booked in this window, so there is no conduct to compare. Widen the period
            or post an entry.
          </p>
        ) : (
          <Table minWidth={1080}>
            <THead>
              <Tr>
                <Th>Person</Th>
                <Th align="right">Entries</Th>
                <Th align="right">Re-opened</Th>
                <Th align="right">Approvals</Th>
                <Th align="right">Reasons</Th>
                <Th align="right">Share</Th>
                <Th align="right">Score</Th>
                <Th>Reading</Th>
                <Th align="right"> </Th>
              </Tr>
            </THead>
            {conduct.map((row) => (
              <Tr key={row.actor}>
                <Td>
                  <p className="text-sm font-medium">{row.actor}</p>
                  <p className="font-mono text-[10px] text-muted-foreground">
                    {row.activeDays} day{row.activeDays === 1 ? '' : 's'} active
                    {row.firstAt ? ` · ${row.firstAt.slice(0, 10)} → ${row.lastAt?.slice(0, 10) ?? ''}` : ''}
                    {row.afterHours ? ` · ${row.afterHours} after hours` : ''}
                  </p>
                </Td>
                <Td align="right" mono>
                  {row.entries}
                  {row.masterChanges || row.configChanges || row.complianceActions ? (
                    <p className="text-[10px] text-muted-foreground">
                      +{row.masterChanges} master · +{row.configChanges} settings · +
                      {row.complianceActions} filing
                    </p>
                  ) : null}
                </Td>
                <Td align="right" mono>
                  {row.netChanges}
                  <p className="text-[10px] text-muted-foreground">
                    {row.alterations} alter · {row.deletions} del · {row.unpostings} unpost
                    {row.reposts ? ` · ${row.reposts} repost` : ''}
                  </p>
                </Td>
                <Td align="right" mono>
                  {row.approvalsGiven}
                  {row.selfApprovals ? (
                    <p className="text-[10px] text-brand-red">{row.selfApprovals} their own</p>
                  ) : null}
                  {row.rejectionsGiven ? (
                    <p className="text-[10px] text-muted-foreground">{row.rejectionsGiven} refused</p>
                  ) : null}
                </Td>
                <Td align="right" mono>
                  {row.reasonsRecorded}
                  {row.reasonGaps ? (
                    <p className="text-[10px] text-brand-red">{row.reasonGaps} missing</p>
                  ) : null}
                </Td>
                <Td align="right" mono>
                  {row.alterationShare}%
                </Td>
                <Td align="right" mono className={cn('text-sm', SCORE_TONE(row.score))}>
                  {row.score}
                </Td>
                <Td>
                  <span
                    className={cn(
                      'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                      BAND_TONE[row.band],
                    )}
                  >
                    {conductBandLabel(row.band)}
                  </span>
                  <p className="mt-1 max-w-[26rem] text-[11px] text-muted-foreground">
                    {conductFinding(row)}
                  </p>
                  {row.flags.length > 1 ? (
                    <ul className="mt-1 max-w-[26rem] list-disc pl-4 text-[11px] text-muted-foreground">
                      {row.flags.map((flag) => (
                        <li key={flag}>{flag}</li>
                      ))}
                    </ul>
                  ) : null}
                </Td>
                <Td align="right">
                  <Button variant="link" size="sm" onClick={() => showLog(row.actor)}>
                    <Search className="mr-1 size-3.5" aria-hidden />
                    Their log
                  </Button>
                </Td>
              </Tr>
            ))}
          </Table>
        )}

        <p className="flex items-start gap-2 px-4 pb-4 text-[11px] leading-relaxed text-muted-foreground">
          <Users className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            The score starts at 100 and loses points for what the register can name: self-approval,
            re-opened work, missing reasons, repeat deletions, after-hours movement. It ranks who to
            talk to first — it is not a judgement of anyone&apos;s work, and one correction of a
            genuinely wrong invoice is exactly what a good book looks like. A change made outside
            Nexora is not here either: the log records what this app saw.
          </span>
        </p>
      </section>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Every voucher, master change, order and period update appends an entry. The log lives in
        the demo workspace&apos;s local storage; export it before resetting the demo.
      </p>
    </div>
  );
}
