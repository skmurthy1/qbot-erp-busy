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
/** Razorpay live checkout. Set only when the deployment serves both keys; the secret never reaches the browser. */
let razorpayKey: string | null = null;

export function isDemoMode(): boolean {
  return demoMode;
}

export function setDemoMode(value: boolean): void {
  demoMode = value;
}

export function razorpayKeyId(): string | null {
  return razorpayKey;
}

export function resetDemoModeForTests(): void {
  demoMode = DEFAULT_DEMO_MODE;
  razorpayKey = null;
}

/** Parse one `GET /api/config` answer. Unknown or malformed shapes leave the safe defaults. */
export function applyRemoteConfig(body: unknown): void {
  const value = (body as { demoMode?: unknown } | null)?.demoMode;
  if (typeof value === 'boolean') demoMode = value;
  const gateway = (body as { razorpay?: { enabled?: unknown; keyId?: unknown } } | null)?.razorpay;
  razorpayKey =
    gateway?.enabled === true && typeof gateway.keyId === 'string' && gateway.keyId.length > 0
      ? gateway.keyId
      : null;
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
    applyRemoteConfig(body);
  } catch {
    // Unreachable or non-JSON: stay off. The credentials fail closed either way.
  }
}
