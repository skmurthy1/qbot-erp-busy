import type { MarketingPost } from '@/types/marketing';
import { channelMeta } from '@/lib/marketing/channels';
import { postDateKey, postMoment } from '@/lib/marketing/schedule';
import { istDateKey, istTimeKey, monthGridDates, formatWeekday } from '@/lib/marketing/schedule';
import { cn } from '@/lib/cn';

export function CalendarMonth({
  anchor,
  posts,
  onOpenDay,
  onOpenPost,
  onMove,
}: {
  anchor: string;
  posts: MarketingPost[];
  onOpenDay: (dateKey: string) => void;
  onOpenPost: (id: string) => void;
  onMove: (postId: string, dateKey: string) => void;
}) {
  const today = istDateKey(new Date());
  const dates = monthGridDates(anchor);
  const monthKey = anchor.slice(0, 7);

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
    <div className="overflow-hidden rounded-sm border border-border bg-card">
      <div className="grid grid-cols-7 border-b border-border bg-muted/40">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label) => (
          <div
            key={label}
            className="px-2 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground"
          >
            {label}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {dates.map((dateKey) => {
          const dayPosts = byDay.get(dateKey) ?? [];
          const outside = !dateKey.startsWith(monthKey);
          const isToday = dateKey === today;
          return (
            <div
              key={dateKey}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('text/plain')) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                const postId = event.dataTransfer.getData('text/plain');
                if (postId) onMove(postId, dateKey);
              }}
              className={cn(
                'group min-h-[104px] border-b border-r border-border p-1.5 last:border-r-0',
                outside ? 'bg-muted/20 text-muted-foreground' : 'bg-card',
                isToday && 'ring-1 ring-inset ring-primary/50',
              )}
            >
              <div className="flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => onOpenDay(dateKey)}
                  aria-label={`Open ${dateKey}${dayPosts.length ? `, ${dayPosts.length} posts` : ''}`}
                  className={cn(
                    'inline-flex size-6 items-center justify-center rounded-sm font-mono text-[11px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                    isToday ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'text-foreground',
                  )}
                >
                  {Number(dateKey.slice(-2))}
                </button>
                {dayPosts.length > 0 ? (
                  <span className="font-mono text-[9px] tabular-nums text-muted-foreground">
                    {dayPosts.length}
                  </span>
                ) : null}
              </div>

              <div className="mt-1 space-y-1">
                {dayPosts.slice(0, 2).map((post) => {
                  const meta = channelMeta(post.channel);
                  return (
                    <button
                      key={post.id}
                      type="button"
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData('text/plain', post.id);
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={() => onOpenPost(post.id)}
                      title={`${post.channel} · ${post.hook}`}
                      className={cn(
                        'flex w-full items-center gap-1 rounded-sm border px-1 py-0.5 text-left text-[10px] transition-colors hover:border-primary/50 hover:bg-muted/50',
                        post.status === 'published' || post.status === 'completed'
                          ? 'border-brand-green/40 bg-brand-green/10'
                          : post.status === 'failed'
                            ? 'border-destructive/40 bg-destructive/10'
                            : post.status === 'hold'
                              ? 'border-brand-amber/40 bg-brand-amber/10'
                              : 'border-border bg-card',
                      )}
                    >
                      <span
                        className={cn(
                          'inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm font-mono text-[7px] font-semibold uppercase',
                          meta.kind === 'social'
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-brand-amber text-[#3b2c08]',
                        )}
                        aria-hidden
                      >
                        {meta.short}
                      </span>
                      <span className="shrink-0 font-mono text-[8px] tabular-nums text-muted-foreground">
                        {postMoment(post) ? istTimeKey(postMoment(post) as string) : ''}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{post.hook || post.assetCode}</span>
                    </button>
                  );
                })}
                {dayPosts.length > 2 ? (
                  <button
                    type="button"
                    onClick={() => onOpenDay(dateKey)}
                    className="w-full rounded-sm px-1 text-left font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground"
                  >
                    +{dayPosts.length - 2} more
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
        <div className="flex flex-wrap gap-3 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-primary" /> social
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-brand-amber" /> task
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-brand-green" /> done
          </span>
        </div>
        <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
          Drag a chip to move the date · {formatWeekday(dates[0])} {dates[0]} → {dates[41]}
        </p>
      </div>
    </div>
  );
}
