import { useEffect, useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, MoveRight } from 'lucide-react';
import type { MarketingPost } from '@/types/marketing';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import {
  addDateKeyDays,
  formatDayLabel,
  formatIstTime,
  istDateKey,
  postMoment,
} from '@/lib/marketing/schedule';
import { ChannelChip, EmptyState, PostStatusDot } from './primitives';

export function PostDayDialog({
  dateKey,
  posts,
  onClose,
  onOpenPost,
  onCompose,
  onMoveAll,
}: {
  dateKey: string | null;
  posts: MarketingPost[];
  onClose: () => void;
  onOpenPost: (id: string) => void;
  onCompose: (date: string) => void;
  onMoveAll: (targetDate: string) => void;
}) {
  const [target, setTarget] = useState(dateKey ?? '');

  useEffect(() => {
    setTarget(dateKey ?? '');
  }, [dateKey]);

  if (!dateKey) return null;

  const dayPosts = posts
    .filter((post) => {
      const moment = postMoment(post);
      return moment ? istDateKey(moment) === dateKey : false;
    })
    .sort((left, right) => (postMoment(left) ?? '').localeCompare(postMoment(right) ?? ''));

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={formatDayLabel(dateKey)}
      description={`${dayPosts.length} item${dayPosts.length === 1 ? '' : 's'} on this day, using the current filters.`}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button size="sm" onClick={() => onCompose(dateKey)}>
            <CalendarPlus className="size-3.5" />
            New post on this day
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-sm border border-border bg-muted/30 px-3 py-2.5">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Move every post on this day
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setTarget(addDateKeyDays(dateKey, -1))}
              aria-label="Move to the previous day"
            >
              <ChevronLeft className="size-3.5" />
              1 day
            </Button>
            <Field label="Target date" htmlFor="day-move-target" className="min-w-[160px]">
              <Input
                id="day-move-target"
                type="date"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              />
            </Field>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setTarget(addDateKeyDays(dateKey, 1))}
              aria-label="Move to the next day"
            >
              1 day
              <ChevronRight className="size-3.5" />
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (target && target !== dateKey) onMoveAll(target);
              }}
              disabled={!target || target === dateKey || dayPosts.length === 0}
            >
              <MoveRight className="size-3.5" />
              Move {dayPosts.length || 'no'} post{dayPosts.length === 1 ? '' : 's'}
            </Button>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            Keeps each post's IST time of day. This is the keyboard-friendly alternative to drag and drop.
          </p>
        </div>

        {dayPosts.length === 0 ? (
          <EmptyState
            title="Nothing on this day"
            description="Create a post for this date, or move an existing item here from another day."
            action={<Button size="sm" onClick={() => onCompose(dateKey)}>Create a post</Button>}
          />
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border bg-card">
            {dayPosts.map((post) => (
              <li key={post.id}>
                <button
                  type="button"
                  onClick={() => onOpenPost(post.id)}
                  className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {formatIstTime(postMoment(post))}
                      </span>
                      <ChannelChip channel={post.channel} />
                      <PostStatusDot status={post.status} />
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs">{post.hook || post.assetCode}</p>
                  </div>
                  <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {post.assetCode}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
