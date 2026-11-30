'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { login, logout } from '@/lib/server/session';
import { loginGuard, tooManyAttemptsMessage } from '@/lib/server/rateLimit';

/**
 * Client IP as seen by nginx, which is the only public listener and sets
 * X-Real-IP from $remote_addr. X-Forwarded-For is not trusted directly because
 * a caller can supply it; `unknown` only occurs in local development.
 */
async function clientIp(): Promise<string> {
  const store = await headers();
  return store.get('x-real-ip') ?? 'unknown';
}

export async function loginAction(formData: FormData): Promise<void> {
  const email = String(formData.get('email') ?? '');
  const password = String(formData.get('password') ?? '');
  const ip = await clientIp();

  const gate = loginGuard.check(email, ip);
  if (!gate.allowed) {
    redirect(`/login?error=${encodeURIComponent(tooManyAttemptsMessage(gate.retryAfterSeconds))}`);
  }

  const result = await login(email, password);
  if (!result.ok) {
    loginGuard.fail(email, ip);
    redirect(`/login?error=${encodeURIComponent(result.error ?? 'Login failed')}`);
  }
  loginGuard.succeed(email, ip);
  redirect('/');
}

export async function logoutAction(): Promise<void> {
  await logout();
  // Signing out now lands on the public front door, not the password box.
  redirect('/');
}