import type { MarketingChannel, MarketingPost, MarketingTrack } from '@/types/marketing';
import type { ISODate } from '@/types/admin';
import { addDays, startOfMonth } from '@/lib/date';
import { channelMeta } from './channels';

export const IST_TIME_ZONE = 'Asia/Kolkata';

const DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function istDateKey(value: string | Date): ISODate {
  const date = typeof value === 'string' ? new Date(value) : value;
  return DATE_FORMATTER.format(date) as ISODate;
}

export function istTimeKey(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return TIME_FORMATTER.format(date);
}

/** Builds a UTC ISO timestamp from an IST date (YYYY-MM-DD) and time (HH:mm). */
export function istToIso(dateKey: string, time: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Expected YYYY-MM-DD and HH:mm.');
  }
  return new Date(`${dateKey}T${time}:00+05:30`).toISOString();
}

/** Value for <input type="datetime-local"> in IST. */
export function isoToIstInput(iso: string | null): string {
  if (!iso) return '';
  return `${istDateKey(iso)}T${istTimeKey(iso)}`;
}

export function istInputToIso(value: string): string | null {
  if (!value) return null;
  const [dateKey, time] = value.split('T');
  if (!dateKey || !time) return null;
  return istToIso(dateKey, time.slice(0, 5));
}

export function formatIst(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatIstDate(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

export function formatIstTime(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatMonthLabel(dateKey: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${dateKey}T00:00:00Z`));
}

export function formatDayLabel(dateKey: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${dateKey}T00:00:00Z`));
}

export function formatWeekday(dateKey: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
  }).format(new Date(`${dateKey}T00:00:00Z`));
}

export function addDateKeyDays(dateKey: string, days: number): string {
  return addDays(dateKey as ISODate, days);
}

export function startOfWeekMonday(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00Z`);
  const day = date.getUTCDay(); // 0 = Sunday
  const offset = day === 0 ? -6 : 1 - day;
  return addDateKeyDays(dateKey, offset);
}

export function monthGridDates(anchorDateKey: string): string[] {
  const start = startOfWeekMonday(startOfMonth(anchorDateKey as ISODate));
  return Array.from({ length: 42 }, (_, index) => addDateKeyDays(start, index));
}

export function weekDates(anchorDateKey: string): string[] {
  const start = startOfWeekMonday(anchorDateKey);
  return Array.from({ length: 7 }, (_, index) => addDateKeyDays(start, index));
}

export function defaultPlannedFor(dateKey: string, channel: MarketingChannel): string {
  return istToIso(dateKey, channelMeta(channel).defaultTime);
}

export function nextDefaultSlot(channel: MarketingChannel, from = new Date()): string {
  const meta = channelMeta(channel);
  const today = istDateKey(from);
  for (let offset = 0; offset < 14; offset += 1) {
    const candidate = istToIso(addDateKeyDays(today, offset), meta.defaultTime);
    if (new Date(candidate).getTime() > from.getTime() + 60_000) {
      return candidate;
    }
  }
  return istToIso(addDateKeyDays(today, 14), meta.defaultTime);
}

export function postMoment(post: MarketingPost): string | null {
  return post.scheduledFor ?? post.plannedFor;
}

export function postDateKey(post: MarketingPost): string | null {
  const moment = postMoment(post);
  return moment ? istDateKey(moment) : null;
}

export function isPostOverdue(post: MarketingPost, nowIso: string): boolean {
  return (
    post.status === 'scheduled' &&
    Boolean(post.scheduledFor) &&
    (post.scheduledFor as string) <= nowIso
  );
}

export function utmFor(
  channel: MarketingChannel,
  track: MarketingTrack,
  assetCode: string,
): string {
  const meta = channelMeta(channel);
  const params = new URLSearchParams({
    utm_source: meta.utmSource,
    utm_medium: meta.kind === 'social' ? 'social' : 'owned',
    utm_campaign: track === 'Both' ? 'launch-90d' : `launch-90d-${track.toLowerCase()}`,
    utm_content: assetCode.trim() || meta.short,
  });
  return params.toString();
}

export function parseUtm(query: string): [string, string][] {
  const clean = query.replace(/^\?/, '');
  if (!clean) return [];
  return Array.from(new URLSearchParams(clean).entries());
}

export function movePostToDate(post: MarketingPost, dateKey: string): Pick<
  MarketingPost,
  'plannedFor' | 'scheduledFor'
> {
  const plannedTime = post.plannedFor ? istTimeKey(post.plannedFor) : channelMeta(post.channel).defaultTime;
  const plannedFor = istToIso(dateKey, plannedTime);
  const scheduledFor = post.scheduledFor
    ? istToIso(dateKey, istTimeKey(post.scheduledFor))
    : null;
  return { plannedFor, scheduledFor };
}

/**
 * Converts a stored UTC ISO timestamp to a date/time value the user can edit,
 * preserving the IST wall-clock time for moving to another date.
 */
export function istWallClock(iso: string | null, fallbackDate: string): { date: string; time: string } {
  if (!iso) return { date: fallbackDate, time: '09:30' };
  return { date: istDateKey(iso), time: istTimeKey(iso) };
}
