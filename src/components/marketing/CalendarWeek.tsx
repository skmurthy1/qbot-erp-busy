import type { MarketingPost } from '@/types/marketing';
import {
  formatDayLabel,
  istDateKey,
  istTimeKey,
  postDateKey,
  postMoment,
  weekDates,
} from '@/lib/marketing/schedule';
import { cn } from '@/lib/cn';
import { EmptyState, PostStatusDot, ChannelChip } from './primitives';

export function CalendarWeek({
  anchor,
  posts,
  onOpenDay,
  onOpenPost,
}: {
  anchor: string;
  posts: MarketingPost[];
  onOpenDay: (dateKey: string) => void;
  onOpenPost: (id: string) => void;
}) {
  const days = weekDates(anchor);
  const today = istDateKey(new Date());
  const byDay = new Map<string, MarketingPost[]>();
  for (const post of posts) {
    const key = postDateKey(post);
    if (!key) continue;
    const list = byDay.get(key) ?? [];
    list.push(post);
    byDay.set(key, list);
  }
  for (const list of byDay.values()) {
    list.sort((left, right) => (postMoment(left) ?? '').localeCompare(postMoment(right) ?? ''));
  }

  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-7">
      {days.map((dateKey) => {
        const dayPosts = byDay.get(dateKey) ?? [];
        const isToday = dateKey === today;
        return (
          <section
            key={dateKey}
            className={cn(
              'flex min-h-[180px] flex-col rounded-sm border border-border bg-card',
              isToday && 'border-primary/60 ring-1 ring-inset ring-primary/20',
            )}
          >
            <button
              type="button"
              onClick={() => onOpenDay(dateKey)}
              className={cn(
                'flex items-center justify-between gap-2 border-b border-border px-2.5 py-2 text-left transition-colors hover:bg-muted/40',
                isToday && 'bg-primary text-primary-foreground hover:bg-primary/90',
              )}
            >
              <span className="font-serif text-sm">{formatDayLabel(dateKey)}</span>
              <span
                className={cn(
                  'font-mono text-[9px] tabular-nums uppercase tracking-[0.1em]',
                  isToday ? 'text-primary-foreground/80' : 'text-muted-foreground',
                )}
              >
                {dayPosts.length || '—'}
              </span>
            </button>
            <div className="flex-1 space-y-1 p-1.5">
              {dayPosts.length === 0 ? (
                <p className="px-1 py-4 text-center font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                  Nothing planned
                </p>
              ) : (
                dayPosts.map((post) => (
                  <button
                    key={post.id}
                    type="button"
                    onClick={() => onOpenPost(post.id)}
                    className="w-full rounded-sm border border-border px-1.5 py-1 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[9px] tabular-nums text-muted-foreground">
                        {postMoment(post) ? istTimeKey(postMoment(post) as string) : '—'}
                      </span>
                      <PostStatusDot status={post.status} showLabel={false} />
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug">
                      {post.hook || post.assetCode}
                    </p>
                    <div className="mt-1">
                      <ChannelChip channel={post.channel} showTask={false} />
                    </div>
                  </button>
                ))
              )}
            </div>
          </section>
        );
      })}
      {days.every((day) => (byDay.get(day) ?? []).length === 0) ? (
        <div className="sm:col-span-2 xl:col-span-7">
          <EmptyState
            title="No posts in this week"
            description="Change the filters or move the calendar to another week."
          />
        </div>
      ) : null}
    </div>
  );
}
