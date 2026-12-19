/**
 * Stale-build guard.
 *
 * A tab left open across a release keeps running the hashed bundle it loaded, and a
 * hash-only route change never reloads the page. An old bundle can then keep making
 * sign-in and routing decisions that a newer one already fixed. The server names the
 * entry bundle it currently serves at `GET /api/version`; a tab whose own script tag
 * disagrees reloads onto the new build as soon as nothing is being edited.
 */

export const BUILD_CHECK_MS = 60_000;
export const BUILD_RELOAD_KEY = 'nexora.build-reload';
export const BUILD_RELOAD_MIN_MS = 15_000;

const ENTRY_PATTERN = /\/assets\/(index-[A-Za-z0-9_-]+\.js)(?:[?#]|$)/;

/** The entry bundle named by the module script tag(s) the page actually loaded. */
export function runningBuildEntry(scriptSources: readonly string[]): string | null {
  for (const src of scriptSources) {
    const match = ENTRY_PATTERN.exec(src);
    if (match) return match[1];
  }
  return null;
}

export function isStaleBuild(running: string | null, latest: string | null): boolean {
  return Boolean(running && latest && latest !== running);
}

export interface FocusLike {
  tagName?: string;
  isContentEditable?: boolean;
}

/** Never reload out from under a field being typed in or a modal awaiting an answer. */
export function canReloadNow(activeElement: FocusLike | null, modalOpen: boolean): boolean {
  if (modalOpen) return false;
  const tag = activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
  if (activeElement?.isContentEditable) return false;
  return true;
}

interface ReloadRecord {
  from: string;
  to: string;
  at: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function readReloadRecord(storage: StorageLike): ReloadRecord | null {
  try {
    const raw = storage.getItem(BUILD_RELOAD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReloadRecord>;
    if (
      typeof parsed.from !== 'string' ||
      typeof parsed.to !== 'string' ||
      typeof parsed.at !== 'number'
    ) {
      return null;
    }
    return { from: parsed.from, to: parsed.to, at: parsed.at };
  } catch {
    return null;
  }
}

/**
 * A reload onto a pair already attempted is skipped for the rest of the tab session,
 * so a wrongly cached shell cannot make the tab reload in a loop; a different build
 * announcement may try again once the cooldown has passed.
 */
export function shouldAttemptReload(
  storage: StorageLike,
  running: string,
  latest: string,
  now: number,
): boolean {
  const record = readReloadRecord(storage);
  if (!record) return true;
  if (record.from === running && record.to === latest) return false;
  return now - record.at >= BUILD_RELOAD_MIN_MS;
}

export function recordReloadAttempt(
  storage: StorageLike,
  running: string,
  latest: string,
  now: number,
): void {
  try {
    storage.setItem(BUILD_RELOAD_KEY, JSON.stringify({ from: running, to: latest, at: now }));
  } catch {
    // Private-mode storage refusals only cost us the loop guard's memory.
  }
}

export async function fetchLatestBuild(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const response = await fetchImpl('/api/version', {
    cache: 'no-store',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) return null;
  const data = (await response.json()) as { build?: unknown } | null;
  return typeof data?.build === 'string' && data.build ? data.build : null;
}
