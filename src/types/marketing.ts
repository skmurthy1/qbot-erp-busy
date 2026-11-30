export type SocialChannel =
  | 'LinkedIn'
  | 'Instagram'
  | 'Facebook'
  | 'X'
  | 'Threads'
  | 'YouTube'
  | 'TikTok'
  | 'Pinterest'
  | 'Bluesky';

export type ManualChannel =
  | 'Email'
  | 'WhatsApp'
  | 'Blog'
  | 'Community'
  | 'Analytics'
  | 'CA outreach';

export type MarketingChannel = SocialChannel | ManualChannel;
export type ChannelKind = 'social' | 'manual';
export type MarketingTrack = 'SMB' | 'CA' | 'Both';

export type MarketingPillar =
  | 'One entry balanced books'
  | 'Clean output for CA'
  | 'Migration and trust'
  | 'Follow-through on receivables'
  | 'Speed without training'
  | 'Engagement'
  | 'Measurement';

export type PostStatus =
  | 'draft'
  | 'planned'
  | 'in_review'
  | 'approved'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'hold'
  | 'completed'
  | 'cancelled';

export type PostLogKind =
  | 'created'
  | 'edited'
  | 'approval'
  | 'scheduled'
  | 'moved'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'completed'
  | 'metrics'
  | 'imported'
  | 'note';

export interface PostLogEntry {
  at: string;
  kind: PostLogKind;
  message: string;
}

export interface MarketingMetrics {
  impressions?: number;
  likes?: number;
  comments?: number;
  clicks?: number;
  shares?: number;
  enteredAt: string;
}

export interface MarketingPost {
  id: string;
  groupId: string | null;
  channel: MarketingChannel;
  channelKind: ChannelKind;
  track: MarketingTrack;
  pillar: MarketingPillar;
  assetCode: string;
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
  utm: string;
  plannedFor: string | null;
  scheduledFor: string | null;
  status: PostStatus;
  mediaIds: string[];
  owner: string;
  source: 'seed' | 'composer' | 'import';
  campaignWeek?: number;
  permalink?: string;
  publishedAt?: string;
  completedAt?: string;
  metrics?: MarketingMetrics;
  notes?: string;
  linkUrl?: string;
  logs: PostLogEntry[];
  createdAt: string;
  updatedAt: string;
}

export type CardTemplate = 'quote' | 'stat' | 'checklist';

export interface MarketingAsset {
  id: string;
  name: string;
  kind: 'image' | 'video' | 'generated';
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs?: number;
  tags: string[];
  template?: CardTemplate;
  /** Seeded public asset. Uploaded/generated assets keep their blob in IndexedDB. */
  srcUrl?: string;
  thumbKey?: string;
  createdAt: string;
}

export interface MarketingAccount {
  platform: SocialChannel;
  handle: string;
  connected: boolean;
  mode: 'simulated';
}

export interface MarketingSettings {
  timezone: 'Asia/Kolkata';
  approvalRequired: boolean;
  autoRunDue: boolean;
  failNextPublish: boolean;
  defaultHashtags: string[];
  disclosure: string;
  lastRunAt: string | null;
}

export interface MarketingBlocker {
  id: string;
  label: string;
  done: boolean;
  source: 'README.md' | 'claims' | 'studio';
}

export interface MarketingState {
  schemaVersion: 1;
  posts: MarketingPost[];
  assets: MarketingAsset[];
  accounts: MarketingAccount[];
  settings: MarketingSettings;
  blockers: MarketingBlocker[];
  seededAt: string;
  updatedAt: string;
}

export interface CalendarImportRow {
  date: string;
  week: string;
  channel: string;
  track: string;
  pillar: string;
  asset: string;
  hook: string;
  cta: string;
  owner: string;
  status: string;
  utm: string;
}
