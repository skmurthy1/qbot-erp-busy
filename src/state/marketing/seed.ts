import calendarCsv from '../../../marketing/content-calendar.csv?raw';
import type {
  MarketingAsset,
  MarketingBlocker,
  MarketingState,
} from '@/types/marketing';
import { parseCalendarCsv } from '@/lib/marketing/calendar';
import { SOCIAL_CHANNELS } from '@/lib/marketing/channels';

export const DISCLOSURE =
  'Nexora Books is currently a demo build. Data stays in your browser, OTP and payments are simulated, and WhatsApp reminders are click-to-send messages you review before sending. It is not a production filing or payment system.';

const SEED_ASSETS: MarketingAsset[] = [
  {
    id: 'seed-art-01',
    name: 'Ledger paper · navy blocks',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1280,
    tags: ['seed', 'ledger', 'portrait'],
    srcUrl: '/marketing/seed/seed-01.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
  {
    id: 'seed-art-02',
    name: 'Double-entry columns',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1024,
    tags: ['seed', 'ledger', 'square'],
    srcUrl: '/marketing/seed/seed-02.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
  {
    id: 'seed-art-03',
    name: 'Red margin stamp',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1280,
    tags: ['seed', 'paper', 'portrait'],
    srcUrl: '/marketing/seed/seed-03.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
  {
    id: 'seed-art-04',
    name: 'Invoice stack',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1024,
    tags: ['seed', 'paper', 'square'],
    srcUrl: '/marketing/seed/seed-04.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
  {
    id: 'seed-art-05',
    name: 'Receipt rhythm',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1280,
    tags: ['seed', 'receipt', 'portrait'],
    srcUrl: '/marketing/seed/seed-05.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
  {
    id: 'seed-art-06',
    name: 'Ruled grid · red accent',
    kind: 'image',
    mime: 'image/svg+xml',
    bytes: 0,
    width: 1024,
    height: 1024,
    tags: ['seed', 'grid', 'square'],
    srcUrl: '/marketing/seed/seed-06.svg',
    createdAt: '2026-11-17T00:00:00.000Z',
  },
];

const BLOCKERS: MarketingBlocker[] = [
  { id: 'confirm-01', label: 'Launch stage: live pilot, private beta or waitlist', done: false, source: 'README.md' },
  { id: 'confirm-02', label: 'Legal entity name, registered address, real GSTIN and billing email', done: false, source: 'README.md' },
  { id: 'confirm-03', label: 'Production domain and support / WhatsApp number', done: false, source: 'README.md' },
  { id: 'confirm-04', label: 'Refund, cancellation and privacy policies plus grievance officer', done: false, source: 'README.md' },
  { id: 'confirm-05', label: 'Production security model: storage, backup and retention', done: false, source: 'README.md' },
  { id: 'confirm-06', label: 'Payment provider and whether checkout is live or simulated', done: false, source: 'README.md' },
  { id: 'confirm-07', label: 'Named pilot customers or CA partners willing to be quoted', done: false, source: 'README.md' },
  { id: 'confirm-08', label: 'Paid budget and who executes the plan', done: false, source: 'README.md' },
  { id: 'confirm-09', label: 'Language priority: English first, then Hindi / Marathi / Gujarati', done: false, source: 'README.md' },
  { id: 'confirm-10', label: 'Analytics and consent tooling, or acceptance of manual measurement', done: false, source: 'README.md' },
  { id: 'confirm-11', label: 'Founder LinkedIn profile approved as the named voice', done: false, source: 'README.md' },
  { id: 'confirm-12', label: 'Legal review of competitor references and the claims register', done: false, source: 'README.md' },
];

const ACCOUNT_HANDLES: Record<(typeof SOCIAL_CHANNELS)[number], string> = {
  LinkedIn: 'nexora-books-demo',
  Instagram: '@nexora.books.demo',
  Facebook: 'Nexora Books (demo)',
  X: '@nexora_demo',
  Threads: '@nexora.books.demo',
  YouTube: 'Nexora Books Demo',
  TikTok: '@nexora.demo',
  Pinterest: 'nexorabooksdemo',
  Bluesky: '@nexora-demo.bsky.social',
};

export function createSeedState(nowIso = new Date().toISOString()): MarketingState {
  const parsed = parseCalendarCsv(calendarCsv, nowIso, {
    prefix: 'post-seed',
    source: 'seed',
  });

  return {
    schemaVersion: 1,
    posts: parsed.posts,
    assets: SEED_ASSETS,
    accounts: SOCIAL_CHANNELS.map((platform) => ({
      platform,
      handle: ACCOUNT_HANDLES[platform],
      connected: true,
      mode: 'simulated',
    })),
    settings: {
      timezone: 'Asia/Kolkata',
      approvalRequired: true,
      autoRunDue: true,
      failNextPublish: false,
      defaultHashtags: ['#GST', '#Accounting', '#NexoraBooks'],
      disclosure: DISCLOSURE,
      lastRunAt: null,
    },
    blockers: BLOCKERS,
    seededAt: nowIso,
    updatedAt: nowIso,
  };
}

export const SEED_CALENDAR_ERRORS = parseCalendarCsv(calendarCsv, new Date().toISOString()).errors;
