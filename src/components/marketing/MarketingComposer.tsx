import { useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Copy,
  FilePlus2,
  Images,
  Save,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  MarketingChannel,
  MarketingPillar,
  MarketingPost,
  MarketingTrack,
  PostStatus,
} from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import { copyToClipboard } from '@/services/adminService';
import { uid } from '@/lib/id';
import {
  MANUAL_CHANNELS,
  PILLARS,
  SOCIAL_CHANNELS,
  TRACKS,
  channelMeta,
  channelKind,
  composeText,
} from '@/lib/marketing/channels';
import { hasHardViolation, lintPost } from '@/lib/marketing/claims';
import {
  defaultPlannedFor,
  isoToIstInput,
  istDateKey,
  istInputToIso,
  nextDefaultSlot,
  parseUtm,
  utmFor,
} from '@/lib/marketing/schedule';
import {
  validateForApproval,
  validateForPublish,
  validateForSchedule,
} from '@/lib/marketing/transitions';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { ClaimsPanel } from './ClaimsPanel';
import { GraphicCardDialog } from './GraphicCardDialog';
import { MediaPickerDialog } from './MediaPickerDialog';
import { PlatformPreview } from './PlatformPreview';
import { AssetThumb, SectionHeader } from './primitives';

type ScheduleMode = 'now' | 'next' | 'custom';
type Intent = 'draft' | 'review' | 'approve' | 'schedule' | 'publish' | 'task' | 'complete';

const SCHEDULE_MODES = [
  { id: 'now', label: 'Now' },
  { id: 'next', label: 'Next slot' },
  { id: 'custom', label: 'Custom' },
];

function parseHashtags(value: string): string[] {
  const tokens = value
    .split(/[\s,]+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => (token.startsWith('#') ? token : `#${token.replace(/^#+/, '')}`));
  return Array.from(new Set(tokens));
}

function channelLimit(channel: MarketingChannel): number {
  return Math.max(1, channelMeta(channel).maxImages);
}

export function MarketingComposer({
  initialDate,
  editPostId,
  onSaved,
}: {
  initialDate: string | null;
  editPostId: string | null;
  onSaved: () => void;
}) {
  const { state, dispatch, runDueNow } = useMarketing();
  const { toast } = useToast();
  const editing = editPostId
    ? state.posts.find((post) => post.id === editPostId) ?? null
    : null;

  const [channels, setChannels] = useState<MarketingChannel[]>(
    editing ? [editing.channel] : ['LinkedIn'],
  );
  const [track, setTrack] = useState<MarketingTrack>(editing?.track ?? 'SMB');
  const [pillar, setPillar] = useState<MarketingPillar>(
    editing?.pillar ?? 'One entry balanced books',
  );
  const [assetCode, setAssetCode] = useState(
    editing?.assetCode ?? `CMP-${String(Date.now()).slice(-4)}`,
  );
  const [hook, setHook] = useState(editing?.hook ?? '');
  const [caption, setCaption] = useState(editing?.caption ?? '');
  const [cta, setCta] = useState(editing?.cta ?? '');
  const [hashtags, setHashtags] = useState(
    editing ? editing.hashtags.join(' ') : state.settings.defaultHashtags.join(' '),
  );
  const [linkUrl, setLinkUrl] = useState(editing?.linkUrl ?? '');
  const [mediaIds, setMediaIds] = useState<string[]>(editing?.mediaIds ?? []);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('next');
  const [customTime, setCustomTime] = useState(() =>
    isoToIstInput(
      nextDefaultSlot('LinkedIn', new Date()),
    ),
  );
  const [previewChannel, setPreviewChannel] = useState<MarketingChannel>(
    editing?.channel ?? 'LinkedIn',
  );
  const [mediaOpen, setMediaOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [error, setError] = useState('');

  const computedHashtags = parseHashtags(hashtags);
  const media = state.assets.filter((asset) => mediaIds.includes(asset.id));

  const hasManual = channels.some((channel) => channelKind(channel) === 'manual');
  const hasSocial = channels.some((channel) => channelKind(channel) === 'social');
  const manualOnly = hasManual && !hasSocial;

  const draftValue = { hook, caption, cta, hashtags: computedHashtags };
  const violations = lintPost(draftValue);
  const hard = hasHardViolation(violations);

  const previewText = composeText(draftValue);
  const utm = utmFor(previewChannel, track, assetCode);

  const mediaIssues = useMemo(() => {
    const issues: string[] = [];
    for (const channel of channels) {
      const meta = channelMeta(channel);
      if (meta.kind === 'manual') {
        if (mediaIds.length > 0) {
          issues.push(`${channel} is a task; media is not attached in this build.`);
        }
        continue;
      }
      if (meta.requiresMedia && mediaIds.length === 0) {
        issues.push(`${channel} needs an image or video before it can be scheduled.`);
      }
      if (meta.requiresVideo && media.length > 0 && !media.some((asset) => asset.kind === 'video')) {
        issues.push(`${channel} needs a video file, not an image.`);
      }
      if (meta.maxImages > 0 && media.filter((asset) => asset.kind !== 'video').length > meta.maxImages) {
        issues.push(`${channel} accepts up to ${meta.maxImages} image${meta.maxImages === 1 ? '' : 's'}.`);
      }
    }
    return issues;
  }, [channels, mediaIds, media]);

  const toggleChannel = (channel: MarketingChannel) => {
    if (editing) {
      toast('Editing keeps the original channel. Duplicate the post to use another one.');
      return;
    }
    setChannels((previous) => {
      const next = previous.includes(channel)
        ? previous.filter((item) => item !== channel)
        : [...previous, channel];
      if (next.length === 0) return previous;
      if (!next.includes(previewChannel)) setPreviewChannel(next[0]);
      return next;
    });
  };

  const scheduleFor = (channel: MarketingChannel): string => {
    if (scheduleMode === 'custom') {
      return istInputToIso(customTime) ?? '';
    }
    if (scheduleMode === 'now') return new Date().toISOString();
    return nextDefaultSlot(channel);
  };

  const buildPosts = (intent: Intent): MarketingPost[] | null => {
    if (channels.length === 0) {
      setError('Choose at least one channel.');
      return null;
    }
    if (!hook.trim() && !caption.trim()) {
      setError('Add a hook or a caption before saving.');
      return null;
    }
    if (scheduleMode === 'custom' && !istInputToIso(customTime)) {
      setError('Enter a valid IST date and time.');
      return null;
    }
    if (
      (intent === 'schedule' || intent === 'publish') &&
      scheduleMode === 'custom' &&
      (istInputToIso(customTime) ?? '') <= new Date(Date.now() - 60_000).toISOString()
    ) {
      setError('Choose a queue time in the future.');
      return null;
    }

    const at = new Date().toISOString();
    const groupId = editing?.groupId ?? (channels.length > 1 ? uid('group') : null);
    const posts: MarketingPost[] = [];

    for (const channel of channels) {
      const meta = channelMeta(channel);
      const manual = meta.kind === 'manual';
      const chosen =
        intent === 'publish' ? new Date().toISOString() : scheduleFor(channel);
      let status: PostStatus;
      if (intent === 'draft') status = 'draft';
      else if (intent === 'review') status = 'in_review';
      else if (intent === 'approve') status = 'approved';
      else if (intent === 'task') status = 'planned';
      else if (intent === 'complete') status = 'completed';
      else status = manual ? 'planned' : 'scheduled';

      const plannedFor =
        intent === 'draft'
          ? editing?.plannedFor ??
            (initialDate ? defaultPlannedFor(initialDate, channel) : null)
          : manual || intent === 'task' || intent === 'complete'
            ? chosen || (initialDate ? defaultPlannedFor(initialDate, channel) : null)
            : editing?.plannedFor ?? chosen;

      const scheduledFor =
        intent === 'schedule' || intent === 'publish'
          ? manual
            ? null
            : chosen
          : editing?.scheduledFor ?? null;

      const base: MarketingPost = editing ?? {
        id: uid('post'),
        groupId,
        channel,
        channelKind: meta.kind,
        track,
        pillar,
        assetCode,
        hook,
        caption,
        cta,
        hashtags: computedHashtags,
        utm: utmFor(channel, track, assetCode),
        plannedFor,
        scheduledFor,
        status,
        mediaIds: manual ? [] : mediaIds,
        owner: 'Founder',
        source: 'composer',
        campaignWeek: undefined,
        logs: [],
        createdAt: at,
        updatedAt: at,
      };

      const pseudo: MarketingPost = {
        ...base,
        hook,
        caption,
        cta,
        hashtags: computedHashtags,
        status: intent === 'publish' ? 'approved' : status,
        scheduledFor,
        mediaIds: manual ? [] : mediaIds,
      };

      if (intent === 'approve' || intent === 'schedule' || intent === 'publish') {
        const approvalErrors = validateForApproval(pseudo);
        if (approvalErrors.length > 0) {
          setError(approvalErrors[0]);
          return null;
        }
      }
      if (intent === 'schedule' && !manual) {
        const scheduleErrors = validateForSchedule(pseudo, state.assets);
        if (scheduleErrors.length > 0) {
          setError(scheduleErrors[0]);
          return null;
        }
      }
      if (intent === 'publish') {
        const publishErrors = validateForPublish(pseudo, state.assets, state.settings.approvalRequired);
        if (publishErrors.length > 0) {
          setError(publishErrors[0]);
          return null;
        }
      }

      const logs = [...(editing?.logs ?? [])];
      const createdLog = editing
        ? {
            at,
            kind: 'edited' as const,
            message:
              intent === 'schedule' || intent === 'publish'
                ? `Updated and queued for ${scheduledFor ?? plannedFor}.`
                : `Updated in the composer (${status}).`,
          }
        : {
            at,
            kind: 'created' as const,
            message: 'Created in the composer (simulation).',
          };
      logs.push(createdLog);
      if (intent === 'review') {
        logs.push({ at, kind: 'approval', message: 'Sent for approval.' });
      }
      if (intent === 'approve' || intent === 'schedule' || intent === 'publish') {
        logs.push({ at, kind: 'approval', message: 'Approved for scheduling (simulation).' });
      }
      if (intent === 'schedule' || intent === 'publish') {
        logs.push(
          manual
            ? {
                at,
                kind: 'scheduled',
                message: `Task placed on the calendar for ${plannedFor}. Nothing is sent.`,
              }
            : {
                at,
                kind: 'scheduled',
                message: `Scheduled for ${scheduledFor} (simulation).`,
              },
        );
      }
      if (intent === 'complete') {
        logs.push({
          at,
          kind: 'completed',
          message: 'Manual task marked complete from the composer. Nothing was sent.',
        });
      }

      posts.push({
        ...base,
        hook,
        caption,
        cta,
        hashtags: computedHashtags,
        track,
        pillar,
        assetCode,
        utm: utmFor(channel, track, assetCode),
        plannedFor: intent === 'draft' ? plannedFor : manual ? plannedFor : plannedFor,
        scheduledFor,
        status,
        mediaIds: manual ? [] : mediaIds,
        linkUrl: linkUrl.trim() || undefined,
        completedAt: intent === 'complete' ? at : base.completedAt,
        logs: logs.slice(-60),
        updatedAt: at,
      });
    }

    return posts;
  };

  const save = (intent: Intent) => {
    setError('');
    const posts = buildPosts(intent);
    if (!posts) return;

    if (editing) {
      const next = posts[0];
      dispatch({
        type: 'post/update',
        id: editing.id,
        patch: {
          channel: next.channel,
          channelKind: next.channelKind,
          track: next.track,
          pillar: next.pillar,
          assetCode: next.assetCode,
          hook: next.hook,
          caption: next.caption,
          cta: next.cta,
          hashtags: next.hashtags,
          utm: next.utm,
          plannedFor: next.plannedFor,
          scheduledFor: next.scheduledFor,
          status: next.status,
          mediaIds: next.mediaIds,
          linkUrl: next.linkUrl,
          completedAt: next.completedAt,
          logs: next.logs,
        },
      });
    } else {
      dispatch({ type: 'post/create', posts });
    }

    if (intent === 'publish') {
      window.setTimeout(() => runDueNow(), 160);
      toast('Saved and queued for an immediate simulated publish.', 'success');
    } else if (intent === 'schedule') {
      if (scheduleMode === 'now' && !manualOnly) {
        window.setTimeout(() => runDueNow(), 160);
      }
      toast(
        manualOnly
          ? 'Task saved on the calendar. Nothing is sent.'
          : scheduleMode === 'now'
            ? 'Saved and queued now. The simulated publish starts shortly.'
            : 'Saved and scheduled in the simulated queue.',
        'success',
      );
    } else if (intent === 'task') {
      toast('Task saved on the calendar. Nothing is sent.', 'success');
    } else {
      toast(
        intent === 'draft'
          ? 'Draft saved locally.'
          : intent === 'review'
            ? 'Saved and sent for approval.'
            : intent === 'approve'
              ? 'Saved and approved.'
              : 'Task marked complete.',
        'success',
      );
    }
    onSaved();
  };

  const needsApproval =
    !editing || !['approved', 'scheduled', 'published'].includes(editing.status);

  const actionLabel =
    intentLabel(intentPicker(manualOnly, needsApproval, state.settings.approvalRequired));

  function intentPicker(
    manual: boolean,
    needs: boolean,
    approvalRequired: boolean,
  ): Intent {
    if (manual) return 'task';
    if (approvalRequired && needs) return 'schedule';
    return 'schedule';
  }

  function intentLabel(intent: Intent): string {
    if (intent === 'task') return 'Save task';
    return state.settings.approvalRequired && needsApproval ? 'Approve & schedule' : 'Schedule';
  }

  const scheduleMoment =
    scheduleMode === 'custom' ? istInputToIso(customTime) : null;

  return (
    <div className="space-y-4">
      <SectionHeader
        eyebrow={editing ? `Editing ${editing.assetCode}` : 'Composer'}
        title={editing ? 'Edit the queued copy' : 'Write once, adapt per channel'}
        description="Cross-posting creates one post per channel with a shared group. Social posts can be simulated; manual channels become tasks."
        actions={
          <Button variant="secondary" size="sm" onClick={onSaved}>
            Back to queue
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,1fr)]">
        <div className="min-w-0 space-y-4">
          <section className="rounded-sm border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Channels
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Pick one or more. {editing ? 'An existing post keeps one channel.' : 'Each selected channel gets its own post.'}
              </p>
            </div>
            <div className="grid gap-3 px-4 py-3 sm:grid-cols-2">
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Social · simulated publishing
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {SOCIAL_CHANNELS.map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      aria-pressed={channels.includes(channel)}
                      onClick={() => toggleChannel(channel)}
                      className={
                        channels.includes(channel)
                          ? 'rounded-sm border border-primary bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground'
                          : 'rounded-sm border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground'
                      }
                    >
                      {channel}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Manual · tasks only
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {MANUAL_CHANNELS.map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      aria-pressed={channels.includes(channel)}
                      onClick={() => toggleChannel(channel)}
                      className={
                        channels.includes(channel)
                          ? 'rounded-sm border border-brand-amber bg-brand-amber px-2 py-1 text-[11px] font-medium text-[#3b2c08]'
                          : 'rounded-sm border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground'
                      }
                    >
                      {channel}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card px-4 py-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Track" htmlFor="compose-track">
                <Select
                  id="compose-track"
                  value={track}
                  onChange={(event) => setTrack(event.target.value as MarketingTrack)}
                >
                  {TRACKS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Pillar" htmlFor="compose-pillar">
                <Select
                  id="compose-pillar"
                  value={pillar}
                  onChange={(event) => setPillar(event.target.value as MarketingPillar)}
                >
                  {PILLARS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Asset code" htmlFor="compose-asset" hint="Used as utm_content.">
                <Input
                  id="compose-asset"
                  value={assetCode}
                  onChange={(event) => setAssetCode(event.target.value)}
                />
              </Field>
            </div>

            <Field label="Hook" htmlFor="compose-hook" hint="The first line. Keep it specific and claim-safe.">
              <textarea
                id="compose-hook"
                value={hook}
                onChange={(event) => setHook(event.target.value)}
                rows={3}
                className="w-full rounded-sm border border-border bg-card px-3 py-2 font-serif text-base leading-snug focus-visible:border-primary focus-visible:outline-none"
                placeholder="One sale, one balanced entry…"
              />
            </Field>

            <Field label="Caption" htmlFor="compose-caption">
              <textarea
                id="compose-caption"
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
                rows={6}
                className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm leading-relaxed focus-visible:border-primary focus-visible:outline-none"
                placeholder="The body of the post. Describe the workflow, not a guaranteed outcome."
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Call to action" htmlFor="compose-cta" hint="Use “None” to omit.">
                <Input
                  id="compose-cta"
                  value={cta}
                  onChange={(event) => setCta(event.target.value)}
                  placeholder="Try the demo"
                />
              </Field>
              <Field label="Link (optional)" htmlFor="compose-link">
                <Input
                  id="compose-link"
                  value={linkUrl}
                  onChange={(event) => setLinkUrl(event.target.value)}
                  placeholder="https://…"
                />
              </Field>
            </div>

            <Field label="Hashtags" htmlFor="compose-hashtags" hint="Space separated; # is added automatically.">
              <Input
                id="compose-hashtags"
                value={hashtags}
                onChange={(event) => setHashtags(event.target.value)}
              />
            </Field>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border bg-muted/30 px-2.5 py-2">
              <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                UTM
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
                {utm}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const ok = await copyToClipboard(utm);
                  toast(ok ? 'UTM copied.' : 'Clipboard unavailable.', ok ? 'default' : 'error');
                }}
              >
                <Copy className="size-3.5" />
                Copy
              </Button>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
              {parseUtm(utm).map(([key, value]) => (
                <span key={key}>
                  {key}=<span className="text-foreground">{value}</span>
                </span>
              ))}
            </div>
          </section>

          <section className="rounded-sm border border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  Media
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {mediaIds.length} attached · local IndexedDB only
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => setMediaOpen(true)}>
                  <Images className="size-3.5" />
                  Add media
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setCardOpen(true)}>
                  <Sparkles className="size-3.5" />
                  Generate card
                </Button>
              </div>
            </div>

            {media.length > 0 ? (
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {media.map((asset) => (
                  <div key={asset.id} className="relative">
                    <AssetThumb asset={asset} className="aspect-square w-full" />
                    <button
                      type="button"
                      aria-label={`Remove ${asset.name}`}
                      onClick={() => setMediaIds((previous) => previous.filter((id) => id !== asset.id))}
                      className="absolute right-1 top-1 inline-flex size-5 items-center justify-center rounded-sm bg-card/95 text-muted-foreground shadow hover:text-destructive"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 rounded-sm border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                No media attached. Instagram, YouTube, TikTok and Pinterest need media before
                scheduling.
              </p>
            )}

            {mediaIssues.length > 0 ? (
              <ul className="mt-3 space-y-1">
                {mediaIssues.map((issue) => (
                  <li key={issue} className="text-[11px] text-brand-amber">
                    {issue}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="rounded-sm border border-border bg-card px-4 py-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {manualOnly ? 'Task date' : 'Queue timing · Asia/Kolkata'}
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <SegmentedControl
                items={SCHEDULE_MODES}
                value={scheduleMode}
                onChange={(id) => setScheduleMode(id as ScheduleMode)}
                ariaLabel="Schedule mode"
              />
              {scheduleMode === 'custom' ? (
                <Field label="Date and time" htmlFor="compose-custom" className="min-w-[220px]">
                  <Input
                    id="compose-custom"
                    type="datetime-local"
                    value={customTime}
                    onChange={(event) => setCustomTime(event.target.value)}
                  />
                </Field>
              ) : (
                <p className="pb-2 text-xs text-muted-foreground">
                  {scheduleMode === 'now'
                    ? manualOnly
                      ? 'Places the task at the current IST time.'
                      : 'Queues for the next due check (Run due now to start it immediately).'
                    : `Uses each channel's default IST slot${channels.length === 1 ? `: ${channelMeta(channels[0]).defaultTime}` : ''}.`}
                </p>
              )}
            </div>
            {scheduleMoment ? (
              <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                {istDateKey(scheduleMoment)} · {customTime.slice(11, 16)} IST
              </p>
            ) : null}
          </section>

          <ClaimsPanel value={draftValue} />
        </div>

        <aside className="min-w-0 space-y-4">
          <div className="sticky top-[132px] space-y-4">
            <section className="rounded-sm border border-border bg-card px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  Preview
                </p>
                <div className="flex flex-wrap gap-1">
                  {channels.map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      onClick={() => setPreviewChannel(channel)}
                      aria-pressed={previewChannel === channel}
                      className={
                        previewChannel === channel
                          ? 'rounded-sm bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground'
                          : 'rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground'
                      }
                    >
                      {channel}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-3">
                <PlatformPreview
                  channel={previewChannel}
                  hook={hook}
                  caption={caption}
                  cta={cta}
                  hashtags={computedHashtags}
                  assets={media}
                  linkUrl={linkUrl.trim() || undefined}
                  handle={state.accounts.find((account) => account.platform === previewChannel)?.handle}
                />
              </div>
            </section>

            <section className="rounded-sm border border-border bg-card px-3 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Length by channel
              </p>
              <ul className="mt-2 space-y-1.5">
                {channels.map((channel) => {
                  const meta = channelMeta(channel);
                  const length = previewText.length;
                  const over = length > meta.maxChars;
                  return (
                    <li key={channel} className="flex items-center justify-between gap-2">
                      <span className="text-xs">{channel}</span>
                      <span
                        className={`font-mono text-[10px] tabular-nums ${over ? 'text-destructive' : 'text-muted-foreground'}`}
                      >
                        {length} / {meta.maxChars}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {hard ? (
                <p className="mt-2 border-t border-border pt-2 text-[11px] text-destructive">
                  A blocking claims rule is present. You can save a draft, but approval,
                  scheduling and publishing are blocked.
                </p>
              ) : null}
            </section>

            <section className="space-y-2 rounded-sm border border-border bg-card px-3 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Save
              </p>
              {error ? (
                <p className="rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
                  {error}
                </p>
              ) : null}
              <Button className="w-full" onClick={() => save(intentPicker(manualOnly, needsApproval, state.settings.approvalRequired))}>
                {manualOnly ? <FilePlus2 className="size-4" /> : <CalendarClock className="size-4" />}
                {actionLabel}
              </Button>
              {!manualOnly ? (
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => save('publish')}
                >
                  <Send className="size-4" />
                  Publish now (simulation)
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => save('complete')}
                >
                  <CheckCircle2 className="size-4" />
                  Save & mark complete
                </Button>
              )}
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => save('review')}
              >
                <Send className="size-4" />
                Save & request approval
              </Button>
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => save('approve')}
              >
                <CheckCircle2 className="size-4" />
                Save & approve
              </Button>
              <Button
                variant="ghost"
                className="w-full"
                onClick={() => save('draft')}
              >
                <Save className="size-4" />
                Save draft
              </Button>
              <p className="pt-1 text-[10px] leading-relaxed text-muted-foreground">
                {state.settings.approvalRequired
                  ? 'Approval is required in Setup. Scheduling from here records that approval.'
                  : 'Approval is optional in Setup. The post still passes the claims lint.'}
              </p>
            </section>
          </div>
        </aside>
      </div>

      <MediaPickerDialog
        open={mediaOpen}
        onClose={() => setMediaOpen(false)}
        initialSelected={mediaIds}
        max={channelLimit(previewChannel)}
        onPick={setMediaIds}
      />
      <GraphicCardDialog
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        hook={hook}
        cta={cta}
        onCreated={(id) =>
          setMediaIds((previous) =>
            previous.includes(id) ? previous : [...previous, id].slice(0, channelLimit(previewChannel)),
          )
        }
      />
    </div>
  );
}
