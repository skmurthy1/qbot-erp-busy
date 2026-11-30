import type { MarketingState } from '@/types/marketing';

export const MARKETING_KEY = 'nexora.marketing.v1';

export type SaveResult = 'ok' | 'quota' | 'error';

export function loadMarketingState(): MarketingState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(MARKETING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MarketingState> | null;
    if (!parsed || parsed.schemaVersion !== 1) return null;
    if (!Array.isArray(parsed.posts) || !Array.isArray(parsed.assets)) return null;
    if (!Array.isArray(parsed.accounts) || !Array.isArray(parsed.blockers)) return null;
    if (!parsed.settings) return null;
    return parsed as MarketingState;
  } catch {
    return null;
  }
}

export function saveMarketingState(state: MarketingState): SaveResult {
  try {
    window.localStorage.setItem(MARKETING_KEY, JSON.stringify(state));
    return 'ok';
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    ) {
      return 'quota';
    }
    return 'error';
  }
}

export function clearMarketingState(): void {
  try {
    window.localStorage.removeItem(MARKETING_KEY);
  } catch {
    // Storage may be unavailable in private mode; nothing else to do.
  }
}
