import type { MarketingState } from '@/types/marketing';

export const DISCLOSURE =
  'Nexora Books is currently a demo build. Data stays in your browser, OTP and payments are simulated, and WhatsApp reminders are click-to-send messages you review before sending. It is not a production filing or payment system.';

export function createSeedState(nowIso = new Date().toISOString()): MarketingState {
  return {
    schemaVersion: 1,
    posts: [],
    assets: [],
    accounts: [],
    settings: {
      timezone: 'Asia/Kolkata',
      approvalRequired: true,
      autoRunDue: true,
      failNextPublish: false,
      defaultHashtags: [],
      disclosure: DISCLOSURE,
      lastRunAt: null,
    },
    blockers: [],
    seededAt: nowIso,
    updatedAt: nowIso,
  };
}
