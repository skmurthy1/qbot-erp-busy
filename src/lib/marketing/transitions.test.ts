import { describe, expect, it } from 'vitest';
import type { MarketingAsset, MarketingPost } from '@/types/marketing';
import { istToIso } from './schedule';
import {
  canApprove,
  canPublish,
  canSchedule,
  isDone,
  isEditable,
  isOpen,
  validateCopy,
  validateForApproval,
  validateForPublish,
  validateForSchedule,
} from './transitions';

function post(overrides: Partial<MarketingPost> = {}): MarketingPost {
  return {
    id: 'post-1',
    groupId: null,
    channel: 'LinkedIn',
    channelKind: 'social',
    track: 'SMB',
    pillar: 'One entry balanced books',
    assetCode: 'LI-01',
    hook: 'One entry keeps the books balanced.',
    caption: 'Record a sale once and let the voucher do the rest.',
    cta: 'Try the demo',
    hashtags: ['#Accounting'],
    utm: '',
    plannedFor: istToIso('2026-11-24', '09:30'),
    scheduledFor: null,
    status: 'approved',
    mediaIds: [],
    owner: 'Founder',
    source: 'seed',
    logs: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...overrides,
  };
}

function asset(id: string, kind: 'image' | 'video' = 'image'): MarketingAsset {
  return {
    id,
    name: `${id}.png`,
    kind,
    mime: kind === 'video' ? 'video/mp4' : 'image/png',
    bytes: 1024,
    width: 1080,
    height: 1080,
    tags: [],
    createdAt: '2026-11-17T00:00:00.000Z',
  };
}

describe('status guards', () => {
  it('only lets unfinished statuses be edited', () => {
    expect(isEditable('planned')).toBe(true);
    expect(isEditable('approved')).toBe(true);
    expect(isEditable('published')).toBe(false);
    expect(isEditable('publishing')).toBe(false);
  });

  it('approves from draft, planned, review or hold only', () => {
    expect(canApprove('draft')).toBe(true);
    expect(canApprove('hold')).toBe(true);
    expect(canApprove('scheduled')).toBe(false);
    expect(canApprove('published')).toBe(false);
  });

  it('requires approval before scheduling when the rule is on', () => {
    expect(canSchedule('approved', true)).toBe(true);
    expect(canSchedule('planned', true)).toBe(false);
    expect(canSchedule('planned', false)).toBe(true);
    expect(canSchedule('failed', true)).toBe(false);
  });

  it('allows publishing scheduled or approved posts', () => {
    expect(canPublish('scheduled', true)).toBe(true);
    expect(canPublish('approved', true)).toBe(true);
    expect(canPublish('planned', true)).toBe(false);
    expect(canPublish('planned', false)).toBe(true);
  });

  it('treats published and completed as done, cancelled as closed', () => {
    expect(isDone('published')).toBe(true);
    expect(isDone('completed')).toBe(true);
    expect(isDone('scheduled')).toBe(false);
    expect(isOpen('cancelled')).toBe(false);
    expect(isOpen('failed')).toBe(true);
  });
});

describe('validateCopy', () => {
  it('requires a hook or caption', () => {
    const errors = validateCopy(post({ hook: '  ', caption: '' }));
    expect(errors).toContain('Add a hook or caption before this leaves draft.');
  });

  it('blocks hard claims in any field', () => {
    const errors = validateCopy(post({ cta: 'We file GST returns for you' }));
    expect(errors.join(' ')).toContain('Claims check blocks this copy (X-01)');
    expect(validateForApproval(post({ hook: 'Free forever' }))).toHaveLength(1);
  });

  it('enforces each social platform character limit', () => {
    const errors = validateCopy(post({ channel: 'X', hook: 'a'.repeat(281) }));
    expect(errors.join(' ')).toContain('X allows 280 characters');
  });

  it('does not apply social limits to manual tasks', () => {
    const longTask = post({ channel: 'Email', channelKind: 'manual', hook: 'a'.repeat(6000) });
    expect(validateCopy(longTask)).toEqual([]);
  });
});

describe('validateForSchedule', () => {
  it('rejects manual channels', () => {
    const errors = validateForSchedule(
      post({ channel: 'WhatsApp', channelKind: 'manual', scheduledFor: istToIso('2026-11-24', '10:00') }),
      [],
    );
    expect(errors).toContain('Manual channels are tasks; mark them complete instead of scheduling.');
  });

  it('requires a scheduled time', () => {
    expect(validateForSchedule(post(), []).join(' ')).toContain('Choose a date and time');
  });

  it('requires media for Instagram', () => {
    const scheduled = post({ channel: 'Instagram', scheduledFor: istToIso('2026-11-24', '11:30') });
    expect(validateForSchedule(scheduled, []).join(' ')).toContain('Instagram needs an image or video');
    expect(validateForSchedule({ ...scheduled, mediaIds: ['art-1'] }, [asset('art-1')])).toEqual([]);
  });

  it('requires a video for YouTube and TikTok', () => {
    const youtube = post({
      channel: 'YouTube',
      scheduledFor: istToIso('2026-11-24', '18:00'),
      mediaIds: ['art-1'],
    });
    expect(validateForSchedule(youtube, [asset('art-1')]).join(' ')).toContain(
      'YouTube needs a video file',
    );
    expect(validateForSchedule({ ...youtube, mediaIds: ['vid-1'] }, [asset('vid-1', 'video')])).toEqual([]);
  });

  it('caps X image attachments', () => {
    const x = post({
      channel: 'X',
      scheduledFor: istToIso('2026-11-24', '09:00'),
      mediaIds: ['a', 'b', 'c', 'd', 'e'],
    });
    const images = ['a', 'b', 'c', 'd', 'e'].map((id) => asset(id));
    expect(validateForSchedule(x, images).join(' ')).toContain('X allows up to 4 images');
  });
});

describe('validateForPublish', () => {
  it('rejects manual tasks with a mark-complete message', () => {
    const errors = validateForPublish(post({ channel: 'Blog', channelKind: 'manual' }), [], true);
    expect(errors).toContain('Manual channels cannot be published. Mark the task complete.');
  });

  it('still requires approval when the setting is on', () => {
    const errors = validateForPublish(post({ status: 'planned' }), [], true);
    expect(errors).toContain('Approve this post before publishing.');
  });

  it('publishes approved and scheduled posts', () => {
    expect(validateForPublish(post({ status: 'approved' }), [], true)).toEqual([]);
    expect(validateForPublish(post({ status: 'scheduled' }), [], true)).toEqual([]);
  });

  it('keeps media rules on the publish path', () => {
    const instagram = post({ channel: 'Instagram', status: 'scheduled' });
    expect(validateForPublish(instagram, [], true).join(' ')).toContain(
      'Instagram needs an image or video',
    );
  });
});
