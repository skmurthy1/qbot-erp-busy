/**
 * Demo-mode switch.
 *
 * Demo mode is the only thing that permits the published sample credentials — the fixed
 * ERP OTP, the shared console PIN and the seeded CA-firm/portal passwords. It is on for
 * `vite dev` (the offline demo) and off for every production build unless the server
 * says otherwise at `GET /api/config`. The answer is fetched before the first render so
 * no screen can offer a demo credential that the deployment would reject.
 */
import { cloudApiBase } from '@/lib/cloud';

const DEFAULT_DEMO_MODE = Boolean(import.meta.env.DEV);
let demoMode = DEFAULT_DEMO_MODE;

export function isDemoMode(): boolean {
  return demoMode;
}

export function setDemoMode(value: boolean): void {
  demoMode = value;
}

export function resetDemoModeForTests(): void {
  demoMode = DEFAULT_DEMO_MODE;
}

/** Ask the deployment once, before render. Any failure keeps the safe default. */
export async function loadDemoConfig(): Promise<void> {
  if (DEFAULT_DEMO_MODE || typeof window === 'undefined') return;
  try {
    const response = await fetch(`${cloudApiBase(window.location.hostname)}/api/config`, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return;
    const body: unknown = await response.json();
    const value = (body as { demoMode?: unknown } | null)?.demoMode;
    if (typeof value === 'boolean') demoMode = value;
  } catch {
    // Unreachable or non-JSON: stay off. The credentials fail closed either way.
  }
}
