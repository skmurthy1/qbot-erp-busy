import type {
  MarketingChannel,
  MarketingPillar,
  MarketingPost,
  MarketingState,
  MarketingTrack,
  PostStatus,
} from '@/types/marketing';
import { PILLARS, channelMeta } from '@/lib/marketing/channels';
import {
  addDateKeyDays,
  istDateKey,
  postMoment,
} from '@/lib/marketing/schedule';
import { daysBetween } from '@/lib/date';

export const LAUNCH_START = '2026-11-23';
export const LAUNCH_WEEKS = 13;

export function statusCounts(posts: MarketingPost[]): Record<PostStatus, number> {
  const base = {
    draft: 0,
    planned: 0,
    in_review: 0,
    approved: 0,
    scheduled: 0,
    publishing: 0,
    published: 0,
    failed: 0,
    hold: 0,
    completed: 0,
    cancelled: 0,
  } satisfies Record<PostStatus, number>;
  for (const post of posts) {
    base[post.status] += 1;
  }
  return base;
}

export function isDone(post: MarketingPost): boolean {
  return post.status === 'published' || post.status === 'completed';
}

export function openBlockers(state: MarketingState): number {
  return state.blockers.filter((blocker) => !blocker.done).length;
}

export function overduePosts(posts: MarketingPost[], nowIso: string): MarketingPost[] {
  return posts.filter(
    (post) =>
      post.status === 'scheduled' && Boolean(post.scheduledFor) && (post.scheduledFor as string) <= nowIso,
  );
}

export function nextSevenDays(posts: MarketingPost[], nowIso: string): MarketingPost[] {
  const today = istDateKey(nowIso);
  const end = addDateKeyDays(today, 7);
  return posts
    .filter((post) => {
      const moment = postMoment(post);
      if (!moment) return false;
      const key = istDateKey(moment);
      return key >= today && key <= end && !['cancelled', 'completed'].includes(post.status);
    })
    .sort((left, right) => (postMoment(left) ?? '').localeCompare(postMoment(right) ?? ''));
}

export function launchWeekFor(post: MarketingPost): number {
  if (typeof post.campaignWeek === 'number' && post.campaignWeek > 0) {
    return Math.min(LAUNCH_WEEKS, post.campaignWeek);
  }
  const moment = postMoment(post);
  if (!moment) return 1;
  const key = istDateKey(moment);
  const week = Math.floor(daysBetween(LAUNCH_START, key) / 7) + 1;
  return Math.min(LAUNCH_WEEKS, Math.max(1, week));
}

export function weekPhase(week: number): 'Foundation' | 'CA seeding' | 'Scale' {
  if (week <= 4) return 'Foundation';
  if (week <= 8) return 'CA seeding';
  return 'Scale';
}

export interface CadenceWeek {
  week: number;
  total: number;
  done: number;
  phase: 'Foundation' | 'CA seeding' | 'Scale';
}

export function cadenceWeeks(posts: MarketingPost[]): CadenceWeek[] {
  const weeks = Array.from({ length: LAUNCH_WEEKS }, (_, index) => ({
    week: index + 1,
    total: 0,
    done: 0,
    phase: weekPhase(index + 1),
  }));
  for (const post of posts) {
    if (post.status === 'cancelled') continue;
    const week = launchWeekFor(post);
    const entry = weeks[week - 1];
    entry.total += 1;
    if (isDone(post)) entry.done += 1;
  }
  return weeks;
}

export interface ChannelMixRow {
  channel: MarketingChannel;
  total: number;
  done: number;
  kind: 'social' | 'manual';
}

export function channelMix(posts: MarketingPost[]): ChannelMixRow[] {
  const map = new Map<MarketingChannel, ChannelMixRow>();
  for (const post of posts) {
    if (post.status === 'cancelled') continue;
    const existing = map.get(post.channel) ?? {
      channel: post.channel,
      total: 0,
      done: 0,
      kind: channelMeta(post.channel).kind,
    };
    existing.total += 1;
    if (isDone(post)) existing.done += 1;
    map.set(post.channel, existing);
  }
  return Array.from(map.values()).sort((left, right) => right.total - left.total);
}

export interface PillarRow {
  pillar: MarketingPillar;
  total: number;
  done: number;
  published: number;
}

export function pillarCoverage(posts: MarketingPost[]): PillarRow[] {
  return PILLARS.map((pillar) => {
    const rows = posts.filter((post) => post.pillar === pillar && post.status !== 'cancelled');
    return {
      pillar,
      total: rows.length,
      done: rows.filter(isDone).length,
      published: rows.filter((post) => post.status === 'published').length,
    };
  });
}

export function planVsActual(posts: MarketingPost[]): {
  planned: number;
  done: number;
  open: number;
} {
  const rows = posts.filter((post) => post.status !== 'cancelled');
  return {
    planned: rows.length,
    done: rows.filter(isDone).length,
    open: rows.filter((post) => !isDone(post)).length,
  };
}

export function postsForDay(posts: MarketingPost[], dateKey: string): MarketingPost[] {
  return posts
    .filter((post) => {
      const moment = postMoment(post);
      return moment ? istDateKey(moment) === dateKey : false;
    })
    .sort((left, right) => (postMoment(left) ?? '').localeCompare(postMoment(right) ?? ''));
}

export interface PostFilters {
  channel: MarketingChannel | 'all';
  track: MarketingTrack | 'all';
  pillar: MarketingPillar | 'all';
  status: PostStatus | 'all';
  search: string;
  from: string;
  to: string;
}

export const EMPTY_FILTERS: PostFilters = {
  channel: 'all',
  track: 'all',
  pillar: 'all',
  status: 'all',
  search: '',
  from: '',
  to: '',
};

export function filterPosts(posts: MarketingPost[], filters: PostFilters): MarketingPost[] {
  const search = filters.search.trim().toLowerCase();
  return posts.filter((post) => {
    if (filters.channel !== 'all' && post.channel !== filters.channel) return false;
    if (filters.track !== 'all' && post.track !== filters.track) return false;
    if (filters.pillar !== 'all' && post.pillar !== filters.pillar) return false;
    if (filters.status !== 'all' && post.status !== filters.status) return false;

    const moment = postMoment(post);
    const key = moment ? istDateKey(moment) : '';
    if (filters.from && key < filters.from) return false;
    if (filters.to && key > filters.to) return false;

    if (search) {
      const haystack = [
        post.hook,
        post.caption,
        post.cta,
        post.assetCode,
        post.owner,
        post.channel,
        post.pillar,
        post.track,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

export function postProgress(post: MarketingPost): number {
  const steps: PostStatus[] = ['draft', 'planned', 'in_review', 'approved', 'scheduled', 'published'];
  if (post.channelKind === 'manual') {
    const manual: PostStatus[] = ['planned', 'completed'];
    return manual.indexOf(post.status) + 1;
  }
  return steps.indexOf(post.status) + 1;
}
