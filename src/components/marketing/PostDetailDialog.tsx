import { useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Copy,
  ExternalLink,
  Mail,
  MessageCircle,
  Pencil,
  Send,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { MarketingPost } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { copyToClipboard } from '@/services/adminService';
import {
  formatIst,
  formatIstDate,
  isoToIstInput,
  nextDefaultSlot,
} from '@/lib/marketing/schedule';
import {
  canApprove,
  canPublish,
  canSchedule,
  isEditable,
  postMedia,
  postText,
} from '@/lib/marketing/transitions';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { ClaimsPanel } from './ClaimsPanel';
import { MetricsDialog } from './MetricsDialog';
import {
  AssetThumb,
  ChannelChip,
  KeyValue,
  PostStatusDot,
} from './primitives';
import { usePostActions } from './usePostActions';

function mailtoHref(post: MarketingPost): string {
  const subject = post.hook.trim().slice(0, 90) || `Nexora Books · ${post.assetCode}`;
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    postText(post),
  )}`;
}

function whatsappHref(post: MarketingPost): string {
  return `https://wa.me/?text=${encodeURIComponent(postText(post))}`;
}

function LogTimeline({ post }: { post: MarketingPost }) {
  const entries = [...post.logs].reverse();
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">No activity recorded.</p>;
  }
  return (
    <ol className="space-y-2">
      {entries.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className="flex gap-2.5">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs leading-relaxed">{entry.message}</p>
            <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
              {entry.kind} · {formatIst(entry.at)}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function PostDetailDialog({
  postId,
  onClose,
  onEdit,
}: {
  postId: string | null;
  onClose: () => void;
  onEdit: (id: string) => void;
}) {
  const { state } = useMarketing();
  const actions = usePostActions();
  const { toast } = useToast();
  const post = state.posts.find((item) => item.id === postId) ?? null;

  const [scheduleValue, setScheduleValue] = useState('');
  const [removeArmed, setRemoveArmed] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  const postScheduledFor = post?.scheduledFor ?? null;
  const resolvedId = post?.id ?? null;

  useEffect(() => {
    if (!post) return;
    setScheduleValue(
      isoToIstInput(post.scheduledFor ?? nextDefaultSlot(post.channel)),
    );
    setNoteDraft(post.notes ?? '');
    setRemoveArmed(false);
    setMetricsOpen(false);
    // Only reset the editor when a different post or a new queue time arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedId, postScheduledFor]);

  if (!post) return null;

  const media = postMedia(post, state.assets);
  const account = state.accounts.find((item) => item.platform === post.channel);
  const isManual = post.channelKind === 'manual';
  const canEdit = isEditable(post.status) && post.status !== 'publishing';

  const copy = async (text: string, label: string) => {
    const ok = await copyToClipboard(text);
    toast(ok ? `${label} copied.` : 'The clipboard is unavailable in this browser.', ok ? 'default' : 'error');
  };

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        size="lg"
        title={post.hook.trim() || `${post.channel} post`}
        description={`${post.assetCode} · ${post.channel} · ${post.track} · ${post.pillar}`}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
            {removeArmed ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => setRemoveArmed(false)}>
                  Keep post
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    actions.remove(post);
                    onClose();
                  }}
                >
                  <Trash2 className="size-3.5" />
                  Delete permanently
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const copyPost = actions.duplicate(post);
                    onEdit(copyPost.id);
                  }}
                >
                  <Copy className="size-3.5" />
                  Duplicate
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setRemoveArmed(true)}>
                  <Trash2 className="size-3.5" />
                  Delete
                </Button>
                {canEdit ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onClose();
                      onEdit(post.id);
                    }}
                  >
                    <Pencil className="size-3.5" />
                    Edit
                  </Button>
                ) : null}
                {!isManual && canApprove(post.status) ? (
                  <Button variant="secondary" size="sm" onClick={() => actions.approve(post)}>
                    <CheckCircle2 className="size-3.5" />
                    Approve
                  </Button>
                ) : null}
                {!isManual && post.status === 'failed' ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      actions.retry(post);
                      onClose();
                    }}
                  >
                    <Undo2 className="size-3.5" />
                    Retry
                  </Button>
                ) : null}
                {!isManual && canPublish(post.status, state.settings.approvalRequired) ? (
                  <Button size="sm" onClick={() => actions.publish(post)}>
                    <Send className="size-3.5" />
                    Publish now
                  </Button>
                ) : null}
                {isManual && !['completed', 'cancelled'].includes(post.status) ? (
                  <Button size="sm" onClick={() => actions.complete(post)}>
                    <CheckCircle2 className="size-3.5" />
                    Mark complete
                  </Button>
                ) : null}
              </>
            )}
          </>
        }
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <ChannelChip channel={post.channel} size="md" />
            <PostStatusDot status={post.status} />
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {post.owner} · week {post.campaignWeek ?? '—'} · {post.source}
            </span>
            {post.groupId ? (
              <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-amber">
                cross-post group
              </span>
            ) : null}
          </div>

          {removeArmed ? (
            <p className="border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Deleting removes the post from this browser only. It cannot be undone.
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-3">
            <KeyValue label="Planned">
              <span className="font-mono text-xs">
                {post.plannedFor ? formatIstDate(post.plannedFor) : 'Not placed'}
              </span>
            </KeyValue>
            <KeyValue label="Queue time">
              <span className="font-mono text-xs">
                {post.scheduledFor ? formatIst(post.scheduledFor) : 'Not scheduled'}
              </span>
            </KeyValue>
            <KeyValue label="Account">
              <span className="text-xs">
                {isManual ? 'Manual task' : account ? `${account.handle}` : 'Disconnected'}
              </span>
            </KeyValue>
          </div>

          <div className="space-y-2 rounded-sm border border-border bg-card px-3.5 py-3">
            <p className="font-serif text-lg leading-snug">
              {post.hook || 'No hook yet.'}
            </p>
            {post.caption ? (
              <p className="whitespace-pre-line text-sm leading-relaxed text-foreground/90">
                {post.caption}
              </p>
            ) : null}
            {post.cta && post.cta !== 'None' ? (
              <p className="text-sm font-medium text-primary">{post.cta}</p>
            ) : null}
            {post.hashtags.length > 0 ? (
              <p className="text-xs text-primary">{post.hashtags.join(' ')}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
              <Button variant="ghost" size="sm" onClick={() => copy(postText(post), 'Post text')}>
                <Copy className="size-3.5" />
                Copy text
              </Button>
              {post.utm ? (
                <Button variant="ghost" size="sm" onClick={() => copy(post.utm, 'UTM string')}>
                  <Copy className="size-3.5" />
                  Copy UTM
                </Button>
              ) : null}
              {post.permalink ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => copy(post.permalink as string, 'Simulated permalink')}
                >
                  <Copy className="size-3.5" />
                  Copy simulated permalink
                </Button>
              ) : null}
            </div>
            {post.permalink ? (
              <p className="truncate font-mono text-[10px] text-muted-foreground">
                {post.permalink} · simulated, does not resolve
              </p>
            ) : null}
          </div>

          {isManual ? (
            <section className="rounded-sm border border-border bg-card px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Manual channel actions
                </p>
                <p className="text-[11px] text-muted-foreground">Nothing sends automatically.</p>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => copy(postText(post), 'Task text')}>
                  <Copy className="size-3.5" />
                  Copy task text
                </Button>
                {post.channel === 'Email' ? (
                  <a
                    href={mailtoHref(post)}
                    className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-card px-3 text-xs font-medium hover:bg-muted"
                  >
                    <Mail className="size-3.5" />
                    Open mail client
                  </a>
                ) : null}
                {post.channel === 'WhatsApp' ? (
                  <a
                    href={whatsappHref(post)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-card px-3 text-xs font-medium hover:bg-muted"
                  >
                    <MessageCircle className="size-3.5" />
                    Open click-to-send
                  </a>
                ) : null}
                {post.notes ? (
                  <span className="inline-flex items-center text-[11px] text-muted-foreground">
                    Note: {post.notes}
                  </span>
                ) : null}
              </div>
            </section>
          ) : null}

          {media.length > 0 ? (
            <section>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Attached media
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {media.map((asset) => (
                  <div key={asset.id}>
                    <AssetThumb
                      asset={asset}
                      videoControls={asset.kind === 'video'}
                      className="aspect-square w-full"
                    />
                    <p className="mt-1 truncate text-[11px] text-muted-foreground">{asset.name}</p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {!isManual && canSchedule(post.status, state.settings.approvalRequired) ? (
            <section className="rounded-sm border border-border bg-card px-3.5 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Queue time · Asia/Kolkata
              </p>
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <Field label="Date and time" htmlFor="detail-schedule" className="min-w-[220px] flex-1">
                  <Input
                    id="detail-schedule"
                    type="datetime-local"
                    value={scheduleValue}
                    onChange={(event) => setScheduleValue(event.target.value)}
                  />
                </Field>
                <Button size="sm" onClick={() => actions.schedule(post, scheduleValue)}>
                  <CalendarClock className="size-3.5" />
                  Schedule
                </Button>
                {post.scheduledFor ? (
                  <Button variant="secondary" size="sm" onClick={() => actions.unschedule(post)}>
                    Unschedule
                  </Button>
                ) : null}
              </div>
              {state.settings.approvalRequired && post.status !== 'approved' ? (
                <p className="mt-2 text-[11px] text-brand-amber">
                  Approval is required before this can be scheduled.
                </p>
              ) : null}
            </section>
          ) : null}

          <ClaimsPanel value={post} />

          {post.utm ? (
            <section className="rounded-sm border border-border bg-card px-3.5 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                UTM parameters
              </p>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                {post.utm.split('&').map((pair) => {
                  const [key, ...rest] = pair.split('=');
                  return (
                    <span key={key}>
                      <span className="text-foreground">{key}</span>={rest.join('=')}
                    </span>
                  );
                })}
              </div>
            </section>
          ) : null}

          {post.metrics ? (
            <section className="rounded-sm border border-border bg-card px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Manually entered results
                </p>
                <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                  {formatIstDate(post.metrics.enteredAt)}
                </p>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(
                  [
                    ['Impressions', post.metrics.impressions],
                    ['Likes', post.metrics.likes],
                    ['Comments', post.metrics.comments],
                    ['Clicks', post.metrics.clicks],
                    ['Shares', post.metrics.shares],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                      {label}
                    </p>
                    <p className="font-mono text-sm tabular-nums">{value ?? '—'}</p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Owner note
            </p>
            <textarea
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              rows={2}
              placeholder="Context for whoever picks this up. No client data."
              className="mt-1.5 w-full rounded-sm border border-border bg-card px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                Stored locally
              </p>
              <Button variant="secondary" size="sm" onClick={() => actions.note(post, noteDraft)}>
                Save note
              </Button>
            </div>
          </section>

          <section>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Activity
            </p>
            <div className="mt-2">
              <LogTimeline post={post} />
            </div>
          </section>

          <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            {post.status === 'published' && post.channelKind === 'social' ? (
              <Button variant="secondary" size="sm" onClick={() => setMetricsOpen(true)}>
                {post.metrics ? 'Edit manual results' : 'Enter results by hand'}
              </Button>
            ) : null}
            {post.status === 'scheduled' ? (
              <Button variant="secondary" size="sm" onClick={() => actions.cancel(post)}>
                Cancel scheduled post
              </Button>
            ) : null}
            {post.permalink ? (
              <a
                href={post.permalink}
                className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-card px-3 text-xs text-muted-foreground hover:bg-muted"
                onClick={(event) => event.preventDefault()}
                title="Simulated permalinks do not open a real page"
              >
                <ExternalLink className="size-3.5" />
                Simulated link · not a real URL
              </a>
            ) : null}
          </div>
        </div>
      </Dialog>

      {metricsOpen ? (
        <MetricsDialog post={post} open={metricsOpen} onClose={() => setMetricsOpen(false)} />
      ) : null}
    </>
  );
}
