import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';

export const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

export interface Account {
  email: string;
  password: string;
  businessName: string;
  stamp: string;
}

export function accountPath(): string {
  return join(process.cwd(), 'e2e-staging', '.account.json');
}

export function shotPath(name: string): string {
  const dir = join(process.cwd(), 'qa-artifacts', 'screens');
  mkdirSync(dir, { recursive: true });
  return join(dir, `${name}.png`);
}

const IGNORED_CONSOLE = [
  /Failed to load resource: the server responded with a status of 401/,
  /Failed to load resource: the server responded with a status of 404 \(Not Found\).*favicon/i,
  /Download the React DevTools/,
];

export interface ConsoleLog {
  errors: string[];
  pageErrors: string[];
}

/** Collect console errors and uncaught exceptions for the whole test. */
export function watchConsole(page: Page): ConsoleLog {
  const log: ConsoleLog = { errors: [], pageErrors: [] };
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return;
    log.errors.push(text);
  });
  page.on('pageerror', (error) => log.pageErrors.push(error.message));
  return log;
}

export async function attachConsole(testInfo: TestInfo, log: ConsoleLog, label: string) {
  const text = [
    `console errors (${log.errors.length}):`,
    ...log.errors.map((entry) => `  ${entry}`),
    `page errors (${log.pageErrors.length}):`,
    ...log.pageErrors.map((entry) => `  ${entry}`),
  ].join('\n');
  await testInfo.attach(`console-${label}`, { body: text, contentType: 'text/plain' });
}

/** The document itself must never scroll sideways; inner tables may scroll in their own box. */
export async function expectNoPageOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  if (metrics.scrollWidth > metrics.innerWidth + 1 || metrics.bodyScrollWidth > metrics.innerWidth + 1) {
    throw new Error(
      `${label}: page overflows horizontally — document ${metrics.scrollWidth}px / body ${metrics.bodyScrollWidth}px at ${metrics.innerWidth}px`,
    );
  }
}

export function saveAccount(account: Account) {
  writeFileSync(accountPath(), JSON.stringify(account, null, 2));
}

export function readAccount(): Account {
  return JSON.parse(readFileSync(accountPath(), 'utf8')) as Account;
}

type CachedCookie = Awaited<ReturnType<Page['context']>['cookies']>[number];

function sessionPath(): string {
  return join(process.cwd(), 'e2e-staging', '.session.json');
}

/** The login limiter allows ten attempts per account per window; one context per test
 *  would spend that budget on the suite itself. Reuse the cookie after the first sign-in. */
function cachedCookies(account: Account): CachedCookie[] {
  const path = sessionPath();
  if (!existsSync(path)) return [];
  try {
    const cached = JSON.parse(readFileSync(path, 'utf8')) as {
      email?: string;
      stamp?: string;
      cookies?: CachedCookie[];
    };
    return cached.email === account.email && cached.stamp === account.stamp
      ? (cached.cookies ?? [])
      : [];
  } catch {
    return [];
  }
}

function rememberSession(account: Account, cookies: CachedCookie[]) {
  writeFileSync(
    sessionPath(),
    JSON.stringify({ email: account.email, stamp: account.stamp, cookies }, null, 2),
  );
}

/** Acknowledge every "Allow once" gate on screen; a fresh company can raise several. */
export async function allowOnce(page: Page): Promise<number> {
  let clicked = 0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const allow = page.getByRole('button', { name: 'Allow once' });
    if ((await allow.count()) === 0) break;
    await allow.first().click();
    clicked += 1;
    await page.waitForTimeout(50);
  }
  return clicked;
}

/** Select an existing party or create it through the picker, then prove it stuck. */
export async function pickOrCreateParty(page: Page, name: string): Promise<void> {
  const picker = page.locator('#voucher-party');
  await picker.fill(name);
  const option = page.getByRole('option', { name, exact: true });
  if (await option.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await option.click();
  } else {
    const create = page.getByRole('listbox').getByRole('button', { name: '+ Create new account…' });
    if (await create.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await create.click();
      const dialog = page.getByRole('dialog', { name: 'Create account' });
      await expect(dialog).toBeVisible();
      await dialog.locator('#master-create-name').fill(name);
      await dialog.getByRole('button', { name: 'Create & select' }).click();
      await expect(dialog).toBeHidden();
    } else {
      await picker.press('Enter');
    }
  }
  await expect(picker).toHaveValue(name);
}

/** Sign in with the account the auth sweep created and wait for the workspace. */
export async function signIn(page: Page, account: Account = readAccount()) {
  const cookies = cachedCookies(account);
  if (cookies.length > 0) await page.context().addCookies(cookies);
  await page.goto('/?cloud=1#/erp/login');
  const email = page.locator('#cloud-login-email');
  const overview = page.getByRole('heading', { name: 'Overview', exact: true });
  await email.or(overview).first().waitFor({ state: 'visible', timeout: 30_000 });
  if (await email.isVisible()) {
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(overview).toBeVisible({ timeout: 30_000 });
    rememberSession(account, await page.context().cookies());
  } else {
    await expect(overview).toBeVisible({ timeout: 30_000 });
  }
}

/** The active company name and GSTIN printed in the workspace header. */
export async function headerCompany(page: Page): Promise<string> {
  return (await page.locator('header').first().innerText()).trim();
}

export const COMPANY_B_GSTIN = '27AAPFU0939F1ZV';

