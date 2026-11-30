import { useMemo, useState } from 'react';
import { AlertTriangle, Download, PlayCircle, Search, ShieldCheck } from 'lucide-react';
import type { MarketingPost, PostStatus } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import { formatIst, isPostOverdue, postMoment } from '@/lib/marketing/schedule';
import { canApprove, validateForApproval } from '@/lib/marketing/transitions';
import { exportQueueCsv } from '@/services/marketingExport';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { overduePosts, statusCounts } from '@/state/marketing/selectors';
import { PostDetailDialog } from './PostDetailDialog';
import { ChannelChip, EmptyState, PostStatusDot, SectionHeader } from './primitives';

type QueueTab = 'scheduled' | 'publishing' | 'published' | 'failed' | 'drafts' | 'all';

const DRAFT_STATUSES: PostStatus[] = ['draft', 'planned', 'in_review', 'approved', 'hold'];

export function MarketingQueue({ onEdit }: { onEdit: (id: string) => void }) {
  const { state, dispatch, runDueNow } = useMarketing();
  const { toast } = useToast();
  const [tab, setTab] = useState<QueueTab>('scheduled');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);

  const counts = statusCounts(state.posts);
  const overdue = overduePosts(state.posts, new Date().toISOString());

  const byTab = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const match = (post: MarketingPost) => {
      if (!needle) return true;
      return [post.hook, post.caption, post.assetCode, post.channel, post.owner, post.pillar]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    };
    return state.posts
      .filter((post) => {
        if (tab === 'scheduled') return post.status === 'scheduled';
        if (tab === 'publishing') return post.status === 'publishing';
        if (tab === 'published') return post.status === 'published' || post.status === 'completed';
        if (tab === 'failed') return post.status === 'failed';
        if (tab === 'drafts') return DRAFT_STATUSES.includes(post.status);
        return true;
      })
      .filter(match)
      .sort((left, right) => {
        const leftKey =
          left.publishedAt ?? left.scheduledFor ?? left.completedAt ?? postMoment(left) ?? left.updatedAt;
        const rightKey =
          right.publishedAt ??
          right.scheduledFor ??
          right.completedAt ??
          postMoment(right) ??
          right.updatedAt;
        return rightKey.localeCompare(leftKey);
      });
  }, [state.posts, tab, search]);

  const selectable = byTab.filter((post) => post.channelKind === 'social' && canApprove(post.status));
  const allSelected = selectable.length > 0 && selectable.every((post) => selected.includes(post.id));
  const approvedCount = counts.approved;

  const tabs = [
    { id: 'scheduled', label: 'Scheduled', count: counts.scheduled },
    { id: 'publishing', label: 'Publishing', count: counts.publishing },
    { id: 'published', label: 'Published', count: counts.published + counts.completed },
    { id: 'failed', label: 'Failed', count: counts.failed },
    { id: 'drafts', label: 'Drafts', count: DRAFT_STATUSES.reduce((sum, status) => sum + counts[status], 0) },
    { id: 'all', label: 'All', count: state.posts.length },
  ];

  const toggleSelect = (id: string) => {
    setSelected((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id],
    );
  };

  const bulkApprove = () => {
    const chosen = state.posts.filter((post) => selected.includes(post.id));
    const valid: string[] = [];
    for (const post of chosen) {
      const errors = validateForApproval(post);
      if (errors.length === 0) valid.push(post.id);
    }
    if (valid.length === 0) {
      toast('None of the selected posts pass the approval checks.', 'error');
      return;
    }
    dispatch({ type: 'post/approve', ids: valid });
    setSelected([]);
    toast(
      `Approved ${valid.length} post${valid.length === 1 ? '' : 's'}${valid.length < chosen.length ? `; ${chosen.length - valid.length} skipped` : ''}.`,
      'success',
    );
  };

  return (
    <div className="space-y-4">
      <SectionHeader
        eyebrow="Simulated pipeline"
        title="Approvals and the publish queue"
        description="Only scheduled social posts run, and only while this tab is open. Manual rows never leave the browser."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                dispatch({
                  type: 'settings/update',
                  patch: { failNextPublish: !state.settings.failNextPublish },
                });
                toast(
                  state.settings.failNextPublish
                    ? 'Failure test disarmed.'
                    : 'Next simulated publish will fail so you can test retry.',
                  state.settings.failNextPublish ? 'default' : 'error',
                );
              }}
            >
              <AlertTriangle className="size-3.5" />
              {state.settings.failNextPublish ? 'Disarm failure test' : 'Fail next publish (test)'}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => exportQueueCsv(byTab)}>
              <Download className="size-3.5" />
              Export CSV
            </Button>
            <Button
              size="sm"
              onClick={() => {
                const count = runDueNow();
                toast(
                  count > 0
                    ? `Started ${count} simulated publish${count === 1 ? '' : 'es'}.`
                    : 'Nothing is due right now.',
                  count > 0 ? 'success' : 'default',
                );
              }}
            >
              <PlayCircle className="size-3.5" />
              Run due now
            </Button>
          </>
        }
      />

      {state.settings.failNextPublish ? (
        <div className="flex items-center gap-2 border border-brand-amber/40 bg-brand-amber/10 px-3 py-2 text-xs text-[#6b5311]">
          <AlertTriangle className="size-4 shrink-0" />
          Failure test armed. The next simulated publish fails once, then you can retry safely.
        </div>
      ) : null}

      {overdue.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span>
            {overdue.length} scheduled post{overdue.length === 1 ? '' : 's'} passed their queue time
            and have not run.
          </span>
          <span className="font-mono text-[10px] uppercase tracking-[0.1em]">
            {state.settings.autoRunDue ? 'Auto-run is on (30 s check)' : 'Auto-run is off in Setup'}
          </span>
        </div>
      ) : null}

      <div className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
          <Tabs
            items={tabs}
            value={tab}
            onChange={(id) => {
              setTab(id as QueueTab);
              setSelected([]);
            }}
            ariaLabel="Queue status"
          />
          <div className="flex items-center gap-2 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search the queue"
                className="h-8 w-[220px] pl-8"
                aria-label="Search queue"
              />
            </div>
            {selected.length > 0 ? (
              <Button size="sm" onClick={bulkApprove}>
                <ShieldCheck className="size-3.5" />
                Approve {selected.length}
              </Button>
            ) : null}
          </div>
        </div>

        {byTab.length === 0 ? (
          <div className="px-4 pb-4">
            <EmptyState
              title="Nothing in this view"
              description={
                tab === 'scheduled'
                  ? 'Approve a post and set a queue time in the composer to see it here.'
                  : 'Change the tab or clear the search to see other posts.'
              }
            />
          </div>
        ) : (
          <Table minWidth={980} className="border-0">
            <THead>
              <tr>
                <Th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all approvable posts"
                    checked={allSelected}
                    onChange={() => {
                      setSelected(allSelected ? [] : selectable.map((post) => post.id));
                    }}
                    disabled={selectable.length === 0}
                    className="size-3.5 accent-[var(--color-primary)]"
                  />
                </Th>
                <Th>Queue time (IST)</Th>
                <Th>Channel</Th>
                <Th>Post</Th>
                <Th>Status</Th>
                <Th>Track · pillar</Th>
                <Th>Asset</Th>
                <Th align="right">Open</Th>
              </tr>
            </THead>
            <tbody>
              {byTab.map((post) => {
                const late = isPostOverdue(post, new Date().toISOString());
                return (
                  <Tr key={post.id}>
                    <Td>
                      {post.channelKind === 'social' && canApprove(post.status) ? (
                        <input
                          type="checkbox"
                          aria-label={`Select ${post.assetCode}`}
                          checked={selected.includes(post.id)}
                          onChange={() => toggleSelect(post.id)}
                          className="size-3.5 accent-[var(--color-primary)]"
                        />
                      ) : null}
                    </Td>
                    <Td mono className="whitespace-nowrap text-[11px]">
                      <span className={late ? 'text-destructive' : undefined}>
                        {formatIst(post.publishedAt ?? post.scheduledFor ?? post.completedAt ?? postMoment(post))}
                      </span>
                      {late ? (
                        <span className="ml-1 font-mono text-[8px] uppercase tracking-[0.1em] text-destructive">
                          overdue
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      <ChannelChip channel={post.channel} />
                    </Td>
                    <Td>
                      <button
                        type="button"
                        onClick={() => setDetailId(post.id)}
                        className="max-w-[330px] truncate text-left text-xs underline decoration-border underline-offset-4 hover:decoration-primary"
                      >
                        {post.hook || post.assetCode}
                      </button>
                      {post.groupId ? (
                        <span className="ml-2 font-mono text-[8px] uppercase tracking-[0.12em] text-brand-amber">
                          G
                        </span>
                      ) : null}
                      <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                        {post.owner} · {post.source}
                        {post.permalink ? ' · simulated permalink' : ''}
                      </p>
                    </Td>
                    <Td>
                      <PostStatusDot status={post.status} />
                    </Td>
                    <Td className="text-xs">
                      {post.track}
                      <p className="max-w-[160px] truncate text-[10px] text-muted-foreground">
                        {post.pillar}
                      </p>
                    </Td>
                    <Td mono className="text-[10px] text-muted-foreground">
                      {post.assetCode}
                    </Td>
                    <Td align="right">
                      <Button variant="ghost" size="sm" onClick={() => setDetailId(post.id)}>
                        View
                      </Button>
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
            {byTab.length} row{byTab.length === 1 ? '' : 's'} · {approvedCount} approved waiting ·
            {' '}
            {counts.scheduled} queued
          </p>
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
            Auto-run: {state.settings.autoRunDue ? 'on' : 'off'} · last run{' '}
            {state.settings.lastRunAt ? formatIst(state.settings.lastRunAt) : 'never'}
          </p>
        </div>
      </div>

      <PostDetailDialog
        postId={detailId}
        onClose={() => setDetailId(null)}
        onEdit={(id) => {
          setDetailId(null);
          onEdit(id);
        }}
      />
    </div>
  );
}
