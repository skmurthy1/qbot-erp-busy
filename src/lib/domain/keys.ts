// UI-020 / UI-012 / UI-021 — the keyboard model, as data (blueprint §13, SPEC-120).
//
// One registry describes every key the app claims. The dispatcher, the legend and
// the tests all read this file, which is the only way the help screen cannot drift
// from what the app actually binds: there is no second list to drift from.
//
// Tiering is §13.3's honest table, not folklore:
//   A — ours unconditionally (F2–F10, Alt+letter, Ctrl+Alt+anything, Esc, arrows).
//   B — ours with a caveat (F1, F5, F11, F12, Ctrl+P, Ctrl+S, Ctrl+W): we bind them
//       and the legend says so, because a browser may refuse the capture.
//   C — never bound (Ctrl+Shift+I/J/C, Alt+Tab, Ctrl+Tab, Cmd+anything). Listed in
//       UNBOUND_KEYS with the reason, so nobody has to guess why a rumoured
//       shortcut does nothing.
import { VOUCHER_META, canWrite, type Role, type VoucherType } from './types';

export type KeyTier = 'A' | 'B' | 'C';

export type KeyAction =
  | 'palette.open'
  | 'switch.open'
  | 'legend.open'
  | 'overlay.close'
  | 'period.open'
  | 'company.open'
  | 'navigate';

export interface KeyContext {
  /** The firm the user is standing in, or null on the CA console. */
  firmCode: string | null;
  role: Role;
  /** Pathname without query, e.g. `/firm/acme/reports/group`. */
  path: string;
}

export interface KeyBinding {
  id: string;
  /** Accepted combos. keys[0] is what the legend prints; the rest are aliases. */
  keys: string[];
  label: string;
  tier: KeyTier;
  group: KeyGroup;
  action: KeyAction;
  /** Only for `navigate`: a template with {code}. Mouse parity means this route
   *  is also reachable from a menu — never only from the key. */
  href?: string;
  /** Roles that may use the binding. Omitted means everyone. */
  roles?: Role[];
  /** Where the binding is live: the firm workspace, the CA console, or both. */
  scope: 'firm' | 'ca' | 'any';
  /** Why a Tier-B key is Tier B, or why a key is only an alias. Shown in the legend. */
  note?: string;
}

export type KeyGroup = 'Go To' | 'Context' | 'Vouchers' | 'Company' | 'Masters' | 'Reports' | 'Practice' | 'Help';

export const KEY_GROUPS: KeyGroup[] = [
  'Go To',
  'Context',
  'Vouchers',
  'Company',
  'Masters',
  'Reports',
  'Practice',
  'Help',
];

/** The eight types R1 can actually post. A key is only bound when the screen it
 *  opens exists — an Alt+F8 that lands on a "not available" page is worse than no key. */
export const ENTRY_TYPES: VoucherType[] = [
  'sales',
  'purchase',
  'receipt',
  'payment',
  'contra',
  'journal',
  'credit_note',
  'debit_note',
];

/** Voucher types R1 models but has no entry screen for, and the keys Tally users
 *  will try. Listed here so the legend can say so out loud (§13.4 legend discipline). */
export const UNBOUND_VOUCHER_TYPES: { type: VoucherType; key: string; reason: string }[] = [
  { type: 'stock_journal', key: 'Alt+F7', reason: 'R1 has no stock-journal entry screen yet (R2 godowns).' },
  { type: 'quotation', key: 'Alt+F8', reason: 'Order-class documents are not posted in R1.' },
  { type: 'delivery_challan', key: 'Alt+F9', reason: 'Order-class documents are not posted in R1.' },
];

/** Tier C, §13.3: never delivered to the page, so never bound. */
export const UNBOUND_KEYS: { key: string; reason: string }[] = [
  { key: 'Ctrl+Shift+I / J / C', reason: 'Browser devtools — the page never sees the key.' },
  { key: 'Alt+Tab, Ctrl+Tab', reason: 'Window and tab switching, owned by the OS and the browser.' },
  { key: 'Cmd+anything (macOS)', reason: 'The macOS window manager takes it first.' },
  { key: 'Alt+F4', reason: 'Dropped entirely: it would close the tab, and Tally users press it to leave a screen. Esc is the exit key.' },
];

const F = '/firm/{code}';

export const KEY_BINDINGS: KeyBinding[] = [
  // ---- Go To / Switch To / legend / escape --------------------------------
  {
    id: 'go-to',
    keys: ['Alt+G', 'Ctrl+K', '/'],
    label: 'Go To — the command palette',
    tier: 'A',
    group: 'Go To',
    action: 'palette.open',
    scope: 'any',
    note: 'Tally’s Go To. Ctrl+K and / are the web-native aliases; typing in the palette filters it.',
  },
  {
    id: 'switch-to',
    keys: ['Ctrl+G'],
    label: 'Switch To — company and period',
    tier: 'A',
    group: 'Context',
    action: 'switch.open',
    scope: 'any',
    note: 'Changes context, never the page: filters and drafts on screen survive it.',
  },
  {
    id: 'company',
    keys: ['F3'],
    label: 'Select company',
    tier: 'A',
    group: 'Context',
    action: 'company.open',
    roles: ['ca_admin', 'ca_staff'],
    scope: 'any',
    note: 'CA users only — a client login has one company, so there is nothing to switch.',
  },
  {
    id: 'period',
    keys: ['Alt+F2'],
    label: 'Change period',
    tier: 'A',
    group: 'Context',
    action: 'period.open',
    scope: 'firm',
    note: 'Rewrites from/to on the screen you are on; a report’s other filters stay put.',
  },
  {
    id: 'escape',
    keys: ['Esc'],
    label: 'Close the overlay, then leave the screen',
    tier: 'A',
    group: 'Context',
    action: 'overlay.close',
    scope: 'any',
    note: 'The ladder: first press closes the innermost overlay, second goes up one screen, third lands on the dashboard. Nothing logs you out.',
  },
  {
    id: 'legend',
    keys: ['Shift+F1', '?'],
    label: 'Shortcut legend',
    tier: 'A',
    group: 'Help',
    action: 'legend.open',
    scope: 'any',
    note: 'F1 alone is left to the browser — it is Tier B and unreliable, so the legend is on Shift+F1 and ? as well as the status-bar button.',
  },

  // ---- Vouchers (Tally’s own keys, from VOUCHER_META) ---------------------
  ...ENTRY_TYPES.map<KeyBinding>((type) => {
    const meta = VOUCHER_META[type];
    const browserOwned = meta.shortcut === 'F5';
    return {
      id: `voucher-${type}`,
      keys: [meta.shortcut],
      label: `${meta.label} voucher`,
      tier: browserOwned ? 'B' : 'A',
      group: 'Vouchers',
      action: 'navigate',
      href: `${F}/vouchers/new?type=${type}`,
      roles: ['ca_admin', 'ca_staff', 'firm_owner', 'firm_accountant'],
      scope: 'firm',
      note: browserOwned
        ? 'F5 is the browser reload as well; the palette’s Vouchers group and the New voucher screen are the same route without the key.'
        : undefined,
    };
  }),

  // ---- The screens a clerk actually jumps between -------------------------
  { id: 'day-book', keys: [], label: 'Day book', tier: 'A', group: 'Company', action: 'navigate', href: `${F}/vouchers`, scope: 'firm' },
  { id: 'new-voucher', keys: [], label: 'New voucher', tier: 'A', group: 'Company', action: 'navigate', href: `${F}/vouchers/new`, roles: ['ca_admin', 'ca_staff', 'firm_owner', 'firm_accountant'], scope: 'firm' },
  { id: 'masters', keys: [], label: 'Masters — ledgers, items, units', tier: 'A', group: 'Masters', action: 'navigate', href: `${F}/masters`, scope: 'firm' },
  { id: 'trial-balance', keys: [], label: 'Trial balance · P&L · balance sheet', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/reports`, scope: 'firm' },
  { id: 'cash-book', keys: [], label: 'Cash book', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/reports/cash`, scope: 'firm' },
  { id: 'bank-book', keys: [], label: 'Bank book', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/reports/bank`, scope: 'firm' },
  { id: 'group-summary', keys: [], label: 'Group summary', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/reports/group`, scope: 'firm' },
  { id: 'voucher-register', keys: [], label: 'Voucher register', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/reports/register`, scope: 'firm' },
  { id: 'returns', keys: [], label: 'GST returns', tier: 'A', group: 'Reports', action: 'navigate', href: `${F}/returns`, scope: 'firm' },
  { id: 'dashboard', keys: [], label: 'Company gateway', tier: 'A', group: 'Company', action: 'navigate', href: F, scope: 'firm' },

  // ---- The practice (CA side) ---------------------------------------------
  { id: 'practice', keys: [], label: 'Company grid', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca', roles: ['ca_admin', 'ca_staff'], scope: 'ca' },
  { id: 'new-firm', keys: [], label: 'New client firm', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca/firms/new', roles: ['ca_admin'], scope: 'ca' },
  // The form is a section of the practice grid, not a page of its own: /ca/issued is
  // the one-time receipt shown after a submit, so sending a CA there would land them
  // on an empty list instead of the button they were looking for.
  { id: 'credentials', keys: [], label: 'Issue credentials', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca#credentials', roles: ['ca_admin'], scope: 'ca' },
  { id: 'users', keys: [], label: 'Users & access', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca/users', roles: ['ca_admin', 'ca_staff'], scope: 'ca' },
  { id: 'audit', keys: [], label: 'Audit trail', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca/audit', roles: ['ca_admin', 'ca_staff'], scope: 'ca' },
  { id: 'import', keys: [], label: 'Migrate BUSY / Tally data', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca/import', roles: ['ca_admin'], scope: 'ca' },
  { id: 'restore', keys: [], label: 'Restore a backup', tier: 'A', group: 'Practice', action: 'navigate', href: '/ca/restore', roles: ['ca_admin'], scope: 'ca' },
];

/** A firm viewer may read everything and post nothing, so the write bindings are
 *  not merely disabled — they are not bound and not listed. */
export function isLive(binding: KeyBinding, ctx: KeyContext): boolean {
  if (binding.scope === 'firm' && !ctx.firmCode) return false;
  if (binding.scope === 'ca' && ctx.firmCode) return false;
  if (binding.roles && !binding.roles.includes(ctx.role)) return false;
  if (binding.action === 'navigate' && binding.href?.includes('vouchers/new') && !canWrite(ctx.role)) return false;
  return true;
}

export function liveBindings(ctx: KeyContext): KeyBinding[] {
  return KEY_BINDINGS.filter((binding) => isLive(binding, ctx));
}

/** The physical key behind a `KeyboardEvent.code`, for the combos this registry
 *  actually uses. AltGr layouts and some input methods hand back a composed
 *  character instead of the letter, which would make Alt+G unpressable; `code`
 *  is the hardware position and does not get rewritten. */
function physicalKey(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn) return `F${fn[1]}`;
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  return null;
}

/** The combo a KeyboardEvent describes, in the registry's own notation. */
export function comboOf(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  code?: string;
}): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.metaKey) parts.push('Cmd');
  let key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  // The DOM calls it "Escape"; every keyboard table in this app, and every CA who
  // reads the legend, calls it Esc. One notation, spelled the human way.
  if (key === 'Escape') key = 'Esc';
  // A real browser gives key "?" for Shift+/, and its shiftKey is set too; some
  // layouts and every automation harness give key "/". Both mean the legend —
  // plain "/" is still the palette, because that press arrives without shift.
  if (key === '/' && event.shiftKey) key = '?';
  if ((event.ctrlKey || event.altKey) && event.code) {
    const phys = physicalKey(event.code);
    if (phys) key = phys;
  }
  // Shift is only spelled out when it is the difference between two bindings,
  // which in this registry means a function key (Shift+F1 vs F1). A shifted
  // letter is just that letter, and "?" is how Shift+/ arrives — spelling the
  // shift here would make the registry's "?" unpressable.
  if (event.shiftKey && /^F\d+$/.test(key)) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** Keys that must never fire a global binding: a plain "/" in a search box is a
 *  slash, and F5 in a text field is still the browser's reload. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as (HTMLElement & { isContentEditable?: boolean }) | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable === true;
}

/**
 * SPEC-120's resolution order: focused-component bindings → screen bindings →
 * global bindings. A component that wants the key first calls
 * `preventDefault()` on the event, and the dispatcher stands down — one listener,
 * one decision, no second registry to keep in sync.
 */
export function findBinding(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  code?: string;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
}, ctx: KeyContext): KeyBinding | null {
  if (event.defaultPrevented) return null;
  const combo = comboOf(event);
  const typing = isTypingTarget(event.target ?? null);
  if (typing && combo !== 'Esc') return null;
  const bindings = liveBindings(ctx);
  // Screen-scoped bindings (scope matches where the user is standing) win over
  // the ones available everywhere.
  const ranked = bindings
    .map((binding) => ({ binding, specificity: binding.scope === 'any' ? 0 : 1 }))
    .sort((a, b) => b.specificity - a.specificity);
  for (const { binding } of ranked) {
    if (binding.keys.includes(combo)) return binding;
  }
  return null;
}

export interface LegendRow {
  keys: string;
  label: string;
  tier: KeyTier;
  note?: string;
}

/** The legend is generated from the registry, filtered by who is asking (TC-010). */
export function legendRows(ctx: KeyContext): LegendRow[] {
  return liveBindings(ctx)
    .filter((binding) => binding.keys.length > 0)
    .map((binding) => ({ keys: binding.keys.join(' / '), label: binding.label, tier: binding.tier, note: binding.note }));
}

export interface PaletteEntry {
  id: string;
  label: string;
  group: KeyGroup;
  keys: string[];
  /** Resolved for the context — a CA console has no {code} to substitute. */
  href: string | null;
  action: KeyAction;
}

export function resolveHref(href: string | undefined, ctx: KeyContext): string | null {
  if (!href) return null;
  if (href.includes('{code}')) return ctx.firmCode ? href.replace('{code}', ctx.firmCode) : null;
  return href;
}

/** Everything the palette can offer this user, in registry order. */
export function paletteEntries(ctx: KeyContext): PaletteEntry[] {
  return liveBindings(ctx).map((binding) => ({
    id: binding.id,
    label: binding.label,
    group: binding.group,
    keys: binding.keys,
    href: resolveHref(binding.href, ctx),
    action: binding.action,
  }));
}

/** The palette's own filter: every word must appear, in any order, and the
 *  tighter the match the higher it ranks. */
export function searchPalette(entries: PaletteEntry[], needle: string): PaletteEntry[] {
  const words = needle.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  const scored: { entry: PaletteEntry; score: number }[] = [];
  for (const entry of entries) {
    const haystack = `${entry.label} ${entry.group} ${entry.keys.join(' ')}`.toLowerCase();
    if (!words.every((word) => haystack.includes(word))) continue;
    const label = entry.label.toLowerCase();
    let score = 50;
    if (label.startsWith(words[0])) score += 40;
    else if (label.includes(words[0])) score += 20;
    if (label === words[0]) score += 30;
    scored.push({ entry, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.entry.label.localeCompare(b.entry.label)).map((row) => row.entry);
}

/** Group order for the palette, keeping only the groups that survived filtering. */
export function groupPalette(entries: PaletteEntry[]): { group: KeyGroup; entries: PaletteEntry[] }[] {
  const present = new Set(entries.map((entry) => entry.group));
  return KEY_GROUPS.filter((group) => present.has(group)).map((group) => ({
    group,
    entries: entries.filter((entry) => entry.group === group),
  }));
}
