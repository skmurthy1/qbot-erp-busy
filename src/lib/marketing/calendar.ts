import type {
  CalendarImportRow,
  MarketingPost,
  PostStatus,
} from '@/types/marketing';
import { parseCsv, toCsv } from './csv';
import {
  channelKind,
  isMarketingChannel,
  isMarketingPillar,
  isMarketingTrack,
} from './channels';
import { defaultPlannedFor, istDateKey } from './schedule';

export interface CalendarParseResult {
  posts: MarketingPost[];
  errors: string[];
  dataRows: number;
}

const HEADERS: (keyof CalendarImportRow)[] = [
  'date',
  'week',
  'channel',
  'track',
  'pillar',
  'asset',
  'hook',
  'cta',
  'owner',
  'status',
  'utm',
];

function normalizeStatus(value: string): PostStatus {
  const clean = value.trim().toLowerCase();
  if (clean === 'planned') return 'planned';
  if (clean === 'hold') return 'hold';
  return 'draft';
}

export function parseCalendarCsv(
  text: string,
  nowIso: string,
  options: { prefix?: string; source?: MarketingPost['source'] } = {},
): CalendarParseResult {
  const rows = parseCsv(text);
  const errors: string[] = [];
  const posts: MarketingPost[] = [];

  if (rows.length === 0) {
    return { posts, errors: ['The file is empty.'], dataRows: 0 };
  }

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const indexes = new Map<keyof CalendarImportRow, number>();
  for (const key of HEADERS) {
    const index = header.indexOf(key);
    if (index === -1) {
      errors.push(`Missing column "${key}".`);
    }
    indexes.set(key, index);
  }
  if (errors.length > 0) {
    return { posts, errors, dataRows: 0 };
  }

  const dataRows = rows.slice(1).filter((row) => row.some((cell) => cell.trim() !== ''));
  const prefix = options.prefix ?? 'post-cal';

  dataRows.forEach((row, index) => {
    const read = (key: keyof CalendarImportRow): string => {
      const column = indexes.get(key);
      return column === undefined ? '' : (row[column] ?? '').trim();
    };

    const date = read('date');
    const channelName = read('channel');
    const trackName = read('track');
    const pillarName = read('pillar');

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      errors.push(`Row ${index + 2}: date "${date || 'blank'}" is not YYYY-MM-DD.`);
      return;
    }
    if (!isMarketingChannel(channelName)) {
      errors.push(`Row ${index + 2}: unknown channel "${channelName}".`);
      return;
    }

    const channel = channelName;
    const track = isMarketingTrack(trackName) ? trackName : 'Both';
    const pillar = isMarketingPillar(pillarName) ? pillarName : 'Engagement';
    const status = normalizeStatus(read('status'));
    const cta = read('cta') || 'None';
    const hook = read('hook');
    const asset = read('asset') || `${channel.toUpperCase()}-${index + 1}`;
    const owner = read('owner') || 'Founder';
    const utm = read('utm').replace(/^\?/, '');
    const week = Number(read('week'));

    const post: MarketingPost = {
      id: `${prefix}-${String(index + 1).padStart(3, '0')}`,
      groupId: null,
      channel,
      channelKind: channelKind(channel),
      track,
      pillar,
      assetCode: asset,
      hook,
      caption: cta !== 'None' ? `${hook}\n\n${cta}` : hook,
      cta,
      hashtags: [],
      utm,
      plannedFor: defaultPlannedFor(date, channel),
      scheduledFor: null,
      status,
      mediaIds: [],
      owner,
      source: options.source ?? 'import',
      campaignWeek: Number.isFinite(week) ? week : undefined,
      logs: [
        {
          at: nowIso,
          kind: 'imported',
          message:
            options.source === 'seed'
              ? 'Imported from the 90-day launch calendar.'
              : 'Imported from a content calendar CSV.',
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    posts.push(post);
  });

  return { posts, errors, dataRows: dataRows.length };
}

export function postsToCalendarCsv(posts: MarketingPost[]): string {
  const rows: (string | number)[][] = [HEADERS];
  for (const post of posts) {
    rows.push([
      post.plannedFor ? istDateKey(post.plannedFor) : '',
      post.campaignWeek ?? '',
      post.channel,
      post.track,
      post.pillar,
      post.assetCode,
      post.hook,
      post.cta,
      post.owner,
      post.status,
      post.utm,
    ]);
  }
  return toCsv(rows);
}
