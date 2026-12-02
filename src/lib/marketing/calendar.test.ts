import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { parseCalendarCsv, postsToCalendarCsv } from './calendar';
import { istToIso } from './schedule';

const NOW = '2026-11-17T00:00:00.000Z';
const CALENDAR_FILE = fileURLToPath(
  new URL('../../../marketing/content-calendar.csv', import.meta.url),
);
const calendarCsv = existsSync(CALENDAR_FILE) ? readFileSync(CALENDAR_FILE, 'utf8') : '';

describe.skipIf(!calendarCsv)('the 90-day seed calendar', () => {
  const parsed = parseCalendarCsv(calendarCsv, NOW, { prefix: 'post-seed', source: 'seed' });

  it('imports every data row without errors', () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.dataRows).toBe(90);
    expect(parsed.posts).toHaveLength(90);
    expect(parsed.posts[0]?.id).toBe('post-seed-001');
    expect(parsed.posts[89]?.id).toBe('post-seed-090');
  });

  it('maps the three CSV statuses to planning states', () => {
    const counts = parsed.posts.reduce<Record<string, number>>((acc, post) => {
      acc[post.status] = (acc[post.status] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ draft: 57, planned: 32, hold: 1 });
  });

  it('keeps every post on the calendar but schedules nothing automatically', () => {
    for (const post of parsed.posts) {
      expect(post.plannedFor).not.toBeNull();
      expect(post.scheduledFor).toBeNull();
    }
  });

  it('treats only LinkedIn and Instagram as social channels', () => {
    const social = parsed.posts.filter((post) => post.channelKind === 'social');
    expect(social.every((post) => ['LinkedIn', 'Instagram'].includes(post.channel))).toBe(true);
    const manual = parsed.posts.filter((post) => post.channelKind === 'manual');
    expect(manual.length).toBeGreaterThan(0);
    expect(manual.every((post) => ['Blog', 'Email', 'WhatsApp', 'Community', 'Analytics', 'CA outreach'].includes(post.channel))).toBe(true);
  });

  it('applies the channel default IST slot', () => {
    const linkedin = parsed.posts.find((post) => post.channel === 'LinkedIn');
    expect(linkedin?.plannedFor).toBe(istToIso('2026-11-23', '09:30'));
    const instagram = parsed.posts.find((post) => post.channel === 'Instagram');
    expect(instagram?.plannedFor).toBe(istToIso('2026-11-24', '11:30'));
  });

  it('preserves owner, asset code, hook, CTA and UTM text', () => {
    const first = parsed.posts[0]!;
    expect(first.assetCode).toBe('LI-SMB-01');
    expect(first.hook).toBe('A sale should not need three entries');
    expect(first.cta).toBe('Open the demo ledger');
    expect(first.owner).toBe('Founder');
    expect(first.campaignWeek).toBe(1);
    expect(first.utm).toBe(
      'utm_source=linkedin&utm_medium=social&utm_campaign=launch-q4&utm_content=li-smb-01',
    );
  });

  it('round-trips the queue back through the calendar format', () => {
    const exported = postsToCalendarCsv(parsed.posts);
    const rows = parseCsv(exported);
    expect(rows).toHaveLength(91);
    expect(rows[0]).toEqual([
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
    ]);
    const reparsed = parseCalendarCsv(exported, NOW);
    expect(reparsed.posts).toHaveLength(90);
    expect(reparsed.errors).toEqual([]);
  });
});

describe('calendar import errors', () => {
  const header = 'date,week,channel,track,pillar,asset,hook,cta,owner,status,utm';

  it('reports a missing column and imports nothing', () => {
    const result = parseCalendarCsv('date,channel\n2026-11-23,LinkedIn', NOW);
    expect(result.posts).toEqual([]);
    expect(result.errors).toContain('Missing column "week".');
  });

  it('skips a bad date and an unknown channel, keeping valid rows', () => {
    const text = [
      header,
      '23-11-2026,1,LinkedIn,SMB,Engagement,A,Hook,None,Founder,Draft,',
      '2026-11-24,1,Oracle,SMB,Engagement,A,Hook,None,Founder,Draft,',
      '"2026-11-25","1","LinkedIn","SMB","Engagement","A","Hook","None","Founder","Planned",""',
    ].join('\n');
    const result = parseCalendarCsv(text, NOW);
    expect(result.dataRows).toBe(3);
    expect(result.posts).toHaveLength(1);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain('is not YYYY-MM-DD');
    expect(result.errors[1]).toContain('unknown channel "Oracle"');
    expect(result.posts[0]?.status).toBe('planned');
    expect(result.posts[0]?.scheduledFor).toBeNull();
  });

  it('builds a caption from hook and CTA, and skips "None"', () => {
    const text = [
      header,
      '2026-11-23,1,LinkedIn,SMB,Engagement,A,Hook,None,Founder,Draft,',
      '2026-11-24,1,LinkedIn,SMB,Engagement,B,Hook,Open demo,Founder,Draft,',
    ].join('\n');
    const { posts } = parseCalendarCsv(text, NOW);
    expect(posts[0]?.caption).toBe('Hook');
    expect(posts[1]?.caption).toBe('Hook\n\nOpen demo');
  });
});
