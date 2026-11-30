import { describe, expect, it } from 'vitest';
import type { MarketingPost } from '@/types/marketing';
import {
  addDateKeyDays,
  istDateKey,
  istInputToIso,
  istToIso,
  isoToIstInput,
  istTimeKey,
  monthGridDates,
  movePostToDate,
  nextDefaultSlot,
  parseUtm,
  startOfWeekMonday,
  utmFor,
  weekDates,
} from './schedule';

function basePost(overrides: Partial<MarketingPost> = {}): MarketingPost {
  return {
    id: 'post-1',
    groupId: null,
    channel: 'LinkedIn',
    channelKind: 'social',
    track: 'SMB',
    pillar: 'One entry balanced books',
    assetCode: 'LI-01',
    hook: 'Hook',
    caption: 'Caption',
    cta: 'None',
    hashtags: [],
    utm: '',
    plannedFor: istToIso('2026-11-24', '09:30'),
    scheduledFor: null,
    status: 'planned',
    mediaIds: [],
    owner: 'Founder',
    source: 'seed',
    logs: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...overrides,
  };
}

describe('IST conversions', () => {
  it('builds UTC from an IST wall clock', () => {
    expect(istToIso('2026-11-23', '09:30')).toBe('2026-11-23T04:00:00.000Z');
    expect(istToIso('2026-11-23', '00:00')).toBe('2026-11-22T18:30:00.000Z');
  });

  it('renders the IST date and time of a UTC timestamp', () => {
    expect(istDateKey('2026-11-23T04:00:00.000Z')).toBe('2026-11-23');
    expect(istTimeKey('2026-11-23T04:00:00.000Z')).toBe('09:30');
  });

  it('round-trips a datetime-local value', () => {
    expect(isoToIstInput('2026-11-23T04:00:00.000Z')).toBe('2026-11-23T09:30');
    expect(istInputToIso('2026-11-23T09:30')).toBe('2026-11-23T04:00:00.000Z');
    expect(istInputToIso('')).toBeNull();
  });
});

describe('calendar helpers', () => {
  it('starts a week on Monday', () => {
    expect(startOfWeekMonday('2026-11-17')).toBe('2026-11-16');
    expect(startOfWeekMonday('2026-11-23')).toBe('2026-11-23');
    expect(startOfWeekMonday('2026-11-22')).toBe('2026-11-16');
  });

  it('returns 42 month cells and 7 week days', () => {
    const grid = monthGridDates('2026-11-01');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-10-26');
    expect(weekDates('2026-11-23')).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ]);
    expect(addDateKeyDays('2026-11-30', 1)).toBe('2026-12-01');
  });

  it('picks the next default slot after the reference time', () => {
    const from = new Date('2026-11-23T04:30:00.000Z'); // 10:00 IST
    expect(nextDefaultSlot('LinkedIn', from)).toBe('2026-11-24T04:00:00.000Z');
    const earlier = new Date('2026-11-23T03:00:00.000Z'); // 08:30 IST
    expect(nextDefaultSlot('LinkedIn', earlier)).toBe('2026-11-23T04:00:00.000Z');
  });

  it('moves a post date while preserving IST times', () => {
    const moved = movePostToDate(
      basePost({ scheduledFor: istToIso('2026-11-24', '18:45') }),
      '2026-12-01',
    );
    expect(moved.plannedFor).toBe(istToIso('2026-12-01', '09:30'));
    expect(moved.scheduledFor).toBe(istToIso('2026-12-01', '18:45'));
  });
});

describe('UTM helpers', () => {
  it('builds channel-specific UTM parameters', () => {
    const query = utmFor('LinkedIn', 'SMB', 'LI-04');
    expect(query).toBe(
      'utm_source=linkedin&utm_medium=social&utm_campaign=launch-90d-smb&utm_content=LI-04',
    );
  });

  it('round-trips parameters through parseUtm', () => {
    const query = utmFor('WhatsApp', 'CA', '');
    const parsed = parseUtm(`?${query}`);
    expect(Object.fromEntries(parsed)).toEqual({
      utm_source: 'whatsapp',
      utm_medium: 'owned',
      utm_campaign: 'launch-90d-ca',
      utm_content: 'wa',
    });
  });
});
