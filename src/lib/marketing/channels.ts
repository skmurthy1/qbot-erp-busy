import type {
  ChannelKind,
  ManualChannel,
  MarketingChannel,
  MarketingPillar,
  MarketingTrack,
  SocialChannel,
} from '@/types/marketing';

export interface ChannelMeta {
  id: MarketingChannel;
  kind: ChannelKind;
  /** Short monogram used instead of third-party logos. */
  short: string;
  defaultTime: string;
  maxChars: number;
  requiresMedia: boolean;
  requiresVideo: boolean;
  maxImages: number;
  allowsVideo: boolean;
  utmSource: string;
  note: string;
}

export const SOCIAL_CHANNELS: SocialChannel[] = [
  'LinkedIn',
  'Instagram',
  'Facebook',
  'X',
  'Threads',
  'YouTube',
  'TikTok',
  'Pinterest',
  'Bluesky',
];

export const MANUAL_CHANNELS: ManualChannel[] = [
  'Email',
  'WhatsApp',
  'Blog',
  'Community',
  'Analytics',
  'CA outreach',
];

export const CHANNELS: MarketingChannel[] = [...SOCIAL_CHANNELS, ...MANUAL_CHANNELS];

export const TRACKS: MarketingTrack[] = ['SMB', 'CA', 'Both'];

export const PILLARS: MarketingPillar[] = [
  'One entry balanced books',
  'Clean output for CA',
  'Migration and trust',
  'Follow-through on receivables',
  'Speed without training',
  'Engagement',
  'Measurement',
];

export const CHANNEL_META: Record<MarketingChannel, ChannelMeta> = {
  LinkedIn: {
    id: 'LinkedIn',
    kind: 'social',
    short: 'in',
    defaultTime: '09:30',
    maxChars: 3000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 10,
    allowsVideo: true,
    utmSource: 'linkedin',
    note: 'Text, image or document carousel; company page optional.',
  },
  Instagram: {
    id: 'Instagram',
    kind: 'social',
    short: 'ig',
    defaultTime: '11:30',
    maxChars: 2200,
    requiresMedia: true,
    requiresVideo: false,
    maxImages: 10,
    allowsVideo: true,
    utmSource: 'instagram',
    note: 'Requires an image or video. Reels and carousels supported.',
  },
  Facebook: {
    id: 'Facebook',
    kind: 'social',
    short: 'fb',
    defaultTime: '10:30',
    maxChars: 63206,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 10,
    allowsVideo: true,
    utmSource: 'facebook',
    note: 'Text, link, image or video on a page.',
  },
  X: {
    id: 'X',
    kind: 'social',
    short: 'x',
    defaultTime: '09:00',
    maxChars: 280,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 4,
    allowsVideo: true,
    utmSource: 'x',
    note: 'Short posts; keep the hook under the limit.',
  },
  Threads: {
    id: 'Threads',
    kind: 'social',
    short: 'th',
    defaultTime: '12:30',
    maxChars: 500,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 10,
    allowsVideo: true,
    utmSource: 'threads',
    note: 'Conversational short posts; media optional.',
  },
  YouTube: {
    id: 'YouTube',
    kind: 'social',
    short: 'yt',
    defaultTime: '18:00',
    maxChars: 5000,
    requiresMedia: true,
    requiresVideo: true,
    maxImages: 0,
    allowsVideo: true,
    utmSource: 'youtube',
    note: 'Requires a video upload; the hook becomes the title.',
  },
  TikTok: {
    id: 'TikTok',
    kind: 'social',
    short: 'tt',
    defaultTime: '19:00',
    maxChars: 2200,
    requiresMedia: true,
    requiresVideo: true,
    maxImages: 0,
    allowsVideo: true,
    utmSource: 'tiktok',
    note: 'Requires a video. Privacy and interaction settings are platform-side.',
  },
  Pinterest: {
    id: 'Pinterest',
    kind: 'social',
    short: 'pin',
    defaultTime: '20:00',
    maxChars: 500,
    requiresMedia: true,
    requiresVideo: false,
    maxImages: 1,
    allowsVideo: true,
    utmSource: 'pinterest',
    note: 'Requires an image and a board in a live account.',
  },
  Bluesky: {
    id: 'Bluesky',
    kind: 'social',
    short: 'bs',
    defaultTime: '09:15',
    maxChars: 300,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 4,
    allowsVideo: true,
    utmSource: 'bluesky',
    note: 'Short posts; media optional.',
  },
  Email: {
    id: 'Email',
    kind: 'manual',
    short: 'em',
    defaultTime: '08:30',
    maxChars: 5000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'email',
    note: 'Task only. Open your mail client and mark it done.',
  },
  WhatsApp: {
    id: 'WhatsApp',
    kind: 'manual',
    short: 'wa',
    defaultTime: '10:00',
    maxChars: 1000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'whatsapp',
    note: 'Click-to-send only. Review the message; nothing is bulk-sent.',
  },
  Blog: {
    id: 'Blog',
    kind: 'manual',
    short: 'bl',
    defaultTime: '10:00',
    maxChars: 100000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'blog',
    note: 'Copy the draft into your CMS and mark it published.',
  },
  Community: {
    id: 'Community',
    kind: 'manual',
    short: 'co',
    defaultTime: '12:00',
    maxChars: 2000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'community',
    note: 'Reply or post manually; record it as done.',
  },
  Analytics: {
    id: 'Analytics',
    kind: 'manual',
    short: 'an',
    defaultTime: '17:00',
    maxChars: 2000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'analytics',
    note: 'Measurement task. Enter metrics by hand.',
  },
  'CA outreach': {
    id: 'CA outreach',
    kind: 'manual',
    short: 'ca',
    defaultTime: '09:00',
    maxChars: 2000,
    requiresMedia: false,
    requiresVideo: false,
    maxImages: 0,
    allowsVideo: false,
    utmSource: 'ca-outreach',
    note: 'Personal outreach. Send from your own account.',
  },
};

export function channelMeta(channel: MarketingChannel): ChannelMeta {
  return CHANNEL_META[channel];
}

export function isSocialChannel(channel: string): channel is SocialChannel {
  return (SOCIAL_CHANNELS as string[]).includes(channel);
}

export function isMarketingChannel(channel: string): channel is MarketingChannel {
  return (CHANNELS as string[]).includes(channel);
}

export function isMarketingTrack(track: string): track is MarketingTrack {
  return (TRACKS as string[]).includes(track);
}

export function isMarketingPillar(pillar: string): pillar is MarketingPillar {
  return (PILLARS as string[]).includes(pillar);
}

export function channelKind(channel: MarketingChannel): ChannelKind {
  return CHANNEL_META[channel].kind;
}

/**
 * The text a platform would receive. CTA "None" and blank fields are skipped.
 */
export function composeText(value: {
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
}): string {
  return [value.hook, value.caption, value.cta === 'None' ? '' : value.cta, value.hashtags.join(' ')]
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n\n');
}

export function charCount(value: {
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
}): number {
  return composeText(value).length;
}
