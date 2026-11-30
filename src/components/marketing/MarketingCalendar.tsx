import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, FilterX, RotateCcw } from 'lucide-react';
import type { ISODate } from '@/types/admin';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import { addMonths } from '@/lib/date';
import { CHANNELS, PILLARS, TRACKS } from '@/lib/marketing/channels';
import {
  addDateKeyDays,
  formatDayLabel,
  formatMonthLabel,
  istDateKey,
  monthGridDates,
  startOfWeekMonday,
  weekDates,
} from '@/lib/marketing/schedule';
import { STATUS_META, STATUS_ORDER } from '@/lib/marketing/transitions';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import {
  EMPTY_FILTERS,
  filterPosts,
  postsForDay,
  type PostFilters,
} from '@/state/marketing/selectors';
import { CalendarList } from './CalendarList';
import { CalendarMonth } from './CalendarMonth';
import { CalendarWeek } from './CalendarWeek';
import { PostDayDialog } from './PostDayDialog';
import { PostDetailDialog } from './PostDetailDialog';
import { SectionHeader } from './primitives';

type CalendarView = 'month' | 'week' | 'list';

const VIEWS = [
  { id: 'month', label: 'Month' },
  { id: 'week', label: 'Week' },
  { id: 'list', label: 'List' },
];

export function MarketingCalendar({
  onCompose,
  onEdit,
}: {
  onCompose: (date?: string) => void;
  onEdit: (id: string) => void;
}) {
  const { state, dispatch } = useMarketing();
  const { toast } = useToast();
  const today = istDateKey(new Date());
  const [view, setView] = useState<CalendarView>('month');
  const [anchor, setAnchor] = useState(today);
  const [filters, setFilters] = useState<PostFilters>({ ...EMPTY_FILTERS });
  const [dayKey, setDayKey] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const filtered = useMemo(() => filterPosts(state.posts, filters), [state.posts, filters]);

  const filtersActive = (Object.keys(EMPTY_FILTERS) as (keyof PostFilters)[]).some(
    (key) => filters[key] !== EMPTY_FILTERS[key],
  );

  const navigate = (direction: -1 | 1) => {
    if (view === 'week') {
      setAnchor(addDateKeyDays(anchor, direction * 7));
      return;
    }
    setAnchor(addMonths(anchor as ISODate, direction));
  };

  const label =
    view === 'week'
      ? `${formatDayLabel(startOfWeekMonday(anchor))} – ${formatDayLabel(addDateKeyDays(startOfWeekMonday(anchor), 6))}`
      : formatMonthLabel(anchor);

  const movePost = (postId: string, target: string) => {
    const post = state.posts.find((item) => item.id === postId);
    if (!post) return;
    dispatch({ type: 'post/moveDate', ids: [post.id], dateKey: target });
    toast(`${post.assetCode} moved to ${target}.`);
  };

  const moveDay = (target: string) => {
    if (!dayKey) return;
    const ids = postsForDay(state.posts, dayKey).map((post) => post.id);
    if (ids.length === 0) return;
    dispatch({ type: 'post/moveDate', ids, dateKey: target });
    toast(`Moved ${ids.length} post${ids.length === 1 ? '' : 's'} to ${target}.`);
    setDayKey(target);
  };

  const patch = (key: keyof PostFilters, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }) as PostFilters);
  };

  return (
    <div className="space-y-4">
      <SectionHeader
        eyebrow="90-day plan"
        title="Publishing calendar"
        description="Month, week or list. Post times are IST; drag a chip or use the day dialog to move a planned date."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setAnchor(today)}>
              <RotateCcw className="size-3.5" />
              Today
            </Button>
            <Button size="sm" onClick={() => onCompose(anchor)}>
              New post
            </Button>
          </>
        }
      />

      <div className="space-y-2 rounded-sm border border-border bg-card px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            items={VIEWS}
            value={view}
            onChange={(id) => setView(id as CalendarView)}
            ariaLabel="Calendar view"
          />
          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(-1)}
              aria-label={`Previous ${view}`}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <p className="min-w-[190px] px-1 text-center font-serif text-sm">{label}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(1)}
              aria-label={`Next ${view}`}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {filtered.length} of {state.posts.length}
            </span>
            {filtersActive ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFilters({ ...EMPTY_FILTERS })}
              >
                <FilterX className="size-3.5" />
                Clear filters
              </Button>
            ) : null}
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          <Field label="Search" htmlFor="cal-search">
            <Input
              id="cal-search"
              value={filters.search}
              onChange={(event) => patch('search', event.target.value)}
              placeholder="Hook, asset, owner"
            />
          </Field>
          <Field label="Channel" htmlFor="cal-channel">
            <Select
              id="cal-channel"
              value={filters.channel}
              onChange={(event) => patch('channel', event.target.value)}
            >
              <option value="all">All channels</option>
              {CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {channel}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status" htmlFor="cal-status">
            <Select
              id="cal-status"
              value={filters.status}
              onChange={(event) => patch('status', event.target.value)}
            >
              <option value="all">All statuses</option>
              {STATUS_ORDER.map((status) => (
                <option key={status} value={status}>
                  {STATUS_META[status].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Track" htmlFor="cal-track">
            <Select
              id="cal-track"
              value={filters.track}
              onChange={(event) => patch('track', event.target.value)}
            >
              <option value="all">All tracks</option>
              {TRACKS.map((track) => (
                <option key={track} value={track}>
                  {track}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Pillar" htmlFor="cal-pillar">
            <Select
              id="cal-pillar"
              value={filters.pillar}
              onChange={(event) => patch('pillar', event.target.value)}
            >
              <option value="all">All pillars</option>
              {PILLARS.map((pillar) => (
                <option key={pillar} value={pillar}>
                  {pillar}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="From" htmlFor="cal-from">
            <Input
              id="cal-from"
              type="date"
              value={filters.from}
              onChange={(event) => patch('from', event.target.value)}
            />
          </Field>
          <Field label="To" htmlFor="cal-to">
            <Input
              id="cal-to"
              type="date"
              value={filters.to}
              onChange={(event) => patch('to', event.target.value)}
            />
          </Field>
        </div>
      </div>

      {view === 'month' ? (
        <CalendarMonth
          anchor={anchor}
          posts={filtered}
          onOpenDay={setDayKey}
          onOpenPost={setDetailId}
          onMove={movePost}
        />
      ) : view === 'week' ? (
        <CalendarWeek
          anchor={anchor}
          posts={filtered}
          onOpenDay={setDayKey}
          onOpenPost={setDetailId}
        />
      ) : (
        <CalendarList posts={filtered} onOpenPost={setDetailId} />
      )}

      <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
        {view === 'month'
          ? `Grid shows ${monthGridDates(anchor).length} days · ${weekDates(anchor).length}-day week · dates in IST`
          : `Asia/Kolkata · fixed offset +05:30 · ${filtered.length} matching posts`}
      </p>

      <PostDayDialog
        dateKey={dayKey}
        posts={filtered}
        onClose={() => setDayKey(null)}
        onOpenPost={(id) => {
          setDayKey(null);
          setDetailId(id);
        }}
        onCompose={(date) => {
          setDayKey(null);
          onCompose(date);
        }}
        onMoveAll={moveDay}
      />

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
