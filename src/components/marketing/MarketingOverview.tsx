import { CalendarDays, ListChecks } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import type { MarketingTab } from '@/lib/route';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import {
  cadenceWeeks,
  channelMix,
  nextSevenDays,
  openBlockers,
  overduePosts,
  pillarCoverage,
  planVsActual,
  statusCounts,
} from '@/state/marketing/selectors';
import { formatIst } from '@/lib/marketing/schedule';
import { cn } from '@/lib/cn';
import {
  CadenceStrip,
  ChannelMixBars,
  ChannelChip,
  EmptyState,
  PostStatusDot,
  SectionHeader,
} from './primitives';

export function MarketingOverview({
  onCompose,
  onOpenTab,
}: {
  onCompose: (date?: string) => void;
  onOpenTab: (tab: MarketingTab) => void;
}) {
  const { state } = useMarketing();
  const now = new Date().toISOString();
  const counts = statusCounts(state.posts);
  const total = state.posts.filter((post) => post.status !== 'cancelled').length;
  const overdue = overduePosts(state.posts, now);
  const upcoming = nextSevenDays(state.posts, now);
  const weeks = cadenceWeeks(state.posts);
  const mix = channelMix(state.posts);
  const pillars = pillarCoverage(state.posts);
  const plan = planVsActual(state.posts);
  const blockers = openBlockers(state);

  const attention = [
    {
      label: 'Overdue in the simulated queue',
      count: overdue.length,
      tab: 'queue' as MarketingTab,
      tone: overdue.length ? 'text-destructive' : 'text-muted-foreground',
    },
    {
      label: 'Failed simulated publishes',
      count: counts.failed,
      tab: 'queue' as MarketingTab,
      tone: counts.failed ? 'text-destructive' : 'text-muted-foreground',
    },
    {
      label: 'Waiting for approval',
      count: counts.in_review,
      tab: 'queue' as MarketingTab,
      tone: counts.in_review ? 'text-brand-amber' : 'text-muted-foreground',
    },
    {
      label: 'On hold',
      count: counts.hold,
      tab: 'queue' as MarketingTab,
      tone: counts.hold ? 'text-brand-amber' : 'text-muted-foreground',
    },
    {
      label: 'Inputs still marked [CONFIRM]',
      count: blockers,
      tab: 'strategy' as MarketingTab,
      tone: blockers ? 'text-brand-amber' : 'text-brand-green',
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="On the calendar" value={total} note="90-day plan · 13 weeks" />
        <KpiCard label="Planned" value={counts.planned} note={`${counts.draft} still in draft`} />
        <KpiCard
          label="Scheduled"
          value={counts.scheduled}
          note={`${counts.approved} approved, unscheduled`}
        />
        <KpiCard
          label="Done"
          value={counts.published + counts.completed}
          note={`${counts.published} social · ${counts.completed} tasks`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="min-w-0 rounded-sm border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <SectionHeader eyebrow="Next 7 days" title="What is coming up" />
            <Button variant="secondary" size="sm" onClick={() => onOpenTab('calendar')}>
              <CalendarDays className="size-3.5" />
              Calendar
            </Button>
          </div>
          {upcoming.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="Nothing scheduled this week"
                description="Plan a post on the calendar or open the composer to start one."
                action={
                  <Button size="sm" onClick={() => onCompose()}>
                    New post
                  </Button>
                }
              />
            </div>
          ) : (
            <Table minWidth={560} className="border-0">
              <THead>
                <tr>
                  <Th>When</Th>
                  <Th>Channel</Th>
                  <Th>Post</Th>
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                {upcoming.slice(0, 7).map((post) => (
                  <Tr key={post.id}>
                    <Td mono className="whitespace-nowrap text-[11px]">
                      {formatIst(post.scheduledFor ?? post.plannedFor)}
                    </Td>
                    <Td>
                      <ChannelChip channel={post.channel} />
                    </Td>
                    <Td>
                      <p className="line-clamp-1 max-w-[320px] text-xs">{post.hook || post.assetCode}</p>
                      <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                        {post.assetCode} · {post.track}
                      </p>
                    </Td>
                    <Td>
                      <PostStatusDot status={post.status} />
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>

        <div className="space-y-4">
          <section className="rounded-sm border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <SectionHeader
                eyebrow="Attention"
                title="Needs a decision"
                description="Counts only. No reach, engagement or revenue is inferred."
              />
            </div>
            <ul className="divide-y divide-border">
              {attention.map((item) => (
                <li key={item.label}>
                  <button
                    type="button"
                    onClick={() => onOpenTab(item.tab)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="text-xs text-muted-foreground">{item.label}</span>
                    <span className={cn('font-mono text-sm tabular-nums', item.tone)}>{item.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-sm border border-border bg-card px-4 py-3">
            <SectionHeader eyebrow="Plan progress" title="13-week cadence" />
            <div className="mt-4">
              <CadenceStrip weeks={weeks} />
            </div>
          </section>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-sm border border-border bg-card px-4 py-4">
          <SectionHeader
            eyebrow="Channel mix"
            title="Where the work sits"
            description="Done / planned. Manual channels are tasks, not automated sends."
          />
          <div className="mt-4">
            <ChannelMixBars rows={mix} />
          </div>
        </section>

        <section className="rounded-sm border border-border bg-card px-4 py-4">
          <SectionHeader
            eyebrow="Pillars"
            title="Message coverage"
            description="Every planned item is mapped to one of the launch pillars."
          />
          <div className="mt-4 space-y-2.5">
            {pillars.map((row) => {
              const percent = row.total ? Math.round((row.done / row.total) * 100) : 0;
              return (
                <div key={row.pillar}>
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span>{row.pillar}</span>
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {row.done}/{row.total} · {percent}%
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-sm bg-muted">
                    <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <SectionHeader
            eyebrow="Plan vs actual"
            title="Completion by pillar"
            description={`${plan.done} done · ${plan.open} open · ${plan.planned} planned.`}
          />
          <Button variant="secondary" size="sm" onClick={() => onOpenTab('queue')}>
            <ListChecks className="size-3.5" />
            Open queue
          </Button>
        </div>
        <Table minWidth={620} className="border-0">
          <THead>
            <tr>
              <Th>Pillar</Th>
              <Th align="right">Planned</Th>
              <Th align="right">Published</Th>
              <Th align="right">Done</Th>
              <Th align="right">Open</Th>
            </tr>
          </THead>
          <tbody>
            {pillars.map((row) => (
              <Tr key={row.pillar}>
                <Td>{row.pillar}</Td>
                <Td mono align="right">
                  {row.total}
                </Td>
                <Td mono align="right">
                  {row.published}
                </Td>
                <Td mono align="right">
                  {row.done}
                </Td>
                <Td mono align="right">
                  {row.total - row.done}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>
    </div>
  );
}
