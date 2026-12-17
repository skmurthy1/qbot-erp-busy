import type { MarketingPost, MarketingState } from '@/types/marketing';
import { downloadText } from '@/services/adminService';
import { postsToCalendarCsv } from '@/lib/marketing/calendar';
import { istDateKey } from '@/lib/marketing/schedule';

function stamp(): string {
  return istDateKey(new Date());
}

export function exportStudioJson(state: MarketingState): void {
  const payload = {
    app: 'CloudBills Marketing Studio',
    mode: 'simulation',
    exportedAt: new Date().toISOString(),
    note: 'Local demo data. Media files live in IndexedDB and are not included in this JSON.',
    state,
  };
  downloadText(
    `nexora-marketing-studio-${stamp()}.json`,
    JSON.stringify(payload, null, 2),
    'application/json',
  );
}

export function exportQueueCsv(posts: MarketingPost[]): void {
  downloadText(`nexora-marketing-queue-${stamp()}.csv`, postsToCalendarCsv(posts), 'text/csv');
}

export function exportCalendarCsv(posts: MarketingPost[]): void {
  downloadText(`nexora-marketing-calendar-${stamp()}.csv`, postsToCalendarCsv(posts), 'text/csv');
}
