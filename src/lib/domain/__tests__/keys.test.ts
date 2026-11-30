// Blueprint §13's keyboard contract, asserted. TC-010 (the legend is generated
// from the bindings, so it cannot drift), TC-011 (a shortcut is never the only
// way — every navigate binding resolves to a real route), TC-014 (no
// browser-reserved combo is presented as bound), and the parity rule that every
// voucher type R1 posts has exactly one key and every type it does not post is
// listed as unbound rather than quietly missing.
import { describe, expect, it } from 'vitest';
import { VOUCHER_META, type Role, type VoucherType } from '../types';
import {
  ENTRY_TYPES,
  KEY_BINDINGS,
  KEY_GROUPS,
  UNBOUND_KEYS,
  UNBOUND_VOUCHER_TYPES,
  comboOf,
  findBinding,
  groupPalette,
  isLive,
  isTypingTarget,
  legendRows,
  liveBindings,
  paletteEntries,
  resolveHref,
  searchPalette,
  type KeyContext,
} from '../keys';

const FIRM: KeyContext = { firmCode: 'acme', role: 'firm_accountant', path: '/firm/acme/vouchers' };
const VIEWER: KeyContext = { firmCode: 'acme', role: 'firm_viewer', path: '/firm/acme/reports' };
const CA: KeyContext = { firmCode: null, role: 'ca_admin', path: '/ca' };
const CA_STAFF: KeyContext = { firmCode: null, role: 'ca_staff', path: '/ca/users' };
const INSIDE: KeyContext = { firmCode: 'acme', role: 'ca_admin', path: '/firm/acme/reports/group' };

/** The routes that exist in R1, straight off src/app. A binding that points
 *  anywhere else is a key that leads to a 404, which is the worst kind. */
const ROUTES = [
  '/firm/{code}',
  '/firm/{code}/vouchers',
  '/firm/{code}/vouchers/new',
  '/firm/{code}/masters',
  '/firm/{code}/reports',
  '/firm/{code}/reports/cash',
  '/firm/{code}/reports/bank',
  '/firm/{code}/reports/group',
  '/firm/{code}/reports/register',
  '/firm/{code}/returns',
  '/ca',
  '/ca/firms/new',
  '/ca/issued',
  '/ca/users',
  '/ca/audit',
  '/ca/import',
  '/ca/restore',
];

function binding(id: string) {
  const found = KEY_BINDINGS.find((row) => row.id === id);
  if (!found) throw new Error(`no binding ${id}`);
  return found;
}

describe('the registry', () => {
  it('gives every voucher type R1 posts exactly one key, matching VOUCHER_META', () => {
    for (const type of ENTRY_TYPES) {
      const matches = KEY_BINDINGS.filter(
        (row) => row.action === 'navigate' && row.href === `/firm/{code}/vouchers/new?type=${type}`,
      );
      expect(matches).toHaveLength(1);
      expect(matches[0].keys).toEqual([VOUCHER_META[type].shortcut]);
      expect(matches[0].id).toBe(`voucher-${type}`);
    }
  });

  it('binds only the types with an entry screen, and names the rest as unbound', () => {
    // Off the href, not the id: `voucher-register` is the Voucher Register screen,
    // not a voucher type, and an id prefix would sweep it into the list.
    const bound = KEY_BINDINGS.map((row) => /vouchers\/new\?type=(\w+)/.exec(row.href ?? '')?.[1]).filter(
      (type): type is VoucherType => Boolean(type),
    );
    for (const unbound of UNBOUND_VOUCHER_TYPES) {
      expect(bound).not.toContain(unbound.type);
      expect(unbound.reason.length).toBeGreaterThan(10);
    }
    const all = Object.keys(VOUCHER_META) as VoucherType[];
    expect(new Set([...bound, ...UNBOUND_VOUCHER_TYPES.map((row) => row.type)])).toEqual(new Set(all));
    expect(bound).toHaveLength(ENTRY_TYPES.length);
  });

  it('never claims a browser-reserved combination', () => {
    const reserved = ['Cmd', 'Alt+Tab', 'Ctrl+Tab', 'Ctrl+Shift+I', 'Ctrl+Shift+J', 'Ctrl+Shift+C', 'Alt+F4'];
    for (const row of KEY_BINDINGS) {
      for (const key of row.keys) {
        for (const name of reserved) expect(`${row.id}:${key}`).not.toContain(name);
      }
    }
    expect(UNBOUND_KEYS.length).toBeGreaterThan(0);
  });

  it('keeps one combo to one binding wherever a user could stand', () => {
    const seen = new Map<string, string[]>();
    for (const row of KEY_BINDINGS) {
      for (const key of row.keys) seen.set(key, [...(seen.get(key) ?? []), row.id]);
    }
    for (const [key, ids] of seen) {
      // An alias shared by two bindings is only allowed if they are never live
      // together, which for this registry means the same scope and roles.
      if (ids.length > 1) throw new Error(`${key} is claimed by ${ids.join(', ')}`);
    }
  });

  it('explains every Tier-B key instead of leaving the user to discover the browser', () => {
    for (const row of KEY_BINDINGS.filter((binding) => binding.tier === 'B')) {
      expect(row.note, `${row.id} is Tier B with no note`).toBeTruthy();
    }
  });

  it('routes every navigate binding to a screen that exists', () => {
    for (const row of KEY_BINDINGS.filter((binding) => binding.action === 'navigate')) {
      expect(row.href, `${row.id} navigates with no href`).toBeTruthy();
      const base = row.href!.split(/[?#]/)[0];
      expect(ROUTES, `${row.id} → ${base}`).toContain(base);
    }
  });
});

describe('who can see what', () => {
  it('unbinds voucher creation for a viewer, keys and palette alike', () => {
    expect(isLive(binding('voucher-sales'), VIEWER)).toBe(false);
    expect(isLive(binding('new-voucher'), VIEWER)).toBe(false);
    expect(isLive(binding('trial-balance'), VIEWER)).toBe(true);
    // The word "voucher" is still allowed — the Voucher Register is a reading
    // screen. What a viewer must not get is a route into an entry form.
    expect(paletteEntries(VIEWER).some((entry) => entry.href?.includes('vouchers/new'))).toBe(false);
    expect(paletteEntries(VIEWER).some((entry) => entry.id === 'voucher-register')).toBe(true);
  });

  it('keeps the practice screens on the CA side and the company screens in a firm', () => {
    expect(isLive(binding('users'), CA)).toBe(true);
    expect(isLive(binding('users'), FIRM)).toBe(false);
    expect(isLive(binding('cash-book'), CA)).toBe(false);
    expect(isLive(binding('cash-book'), INSIDE)).toBe(true);
  });

  it('reserves firm creation, credentials, migration and restore for the CA admin', () => {
    for (const id of ['new-firm', 'credentials', 'import', 'restore']) {
      expect(isLive(binding(id), CA)).toBe(true);
      expect(isLive(binding(id), CA_STAFF)).toBe(false);
    }
    expect(isLive(binding('users'), CA_STAFF)).toBe(true);
    expect(isLive(binding('company'), CA_STAFF)).toBe(true);
  });

  it('offers Select company only to the roles that have more than one company', () => {
    const roles: Role[] = ['ca_admin', 'ca_staff', 'firm_owner', 'firm_accountant', 'firm_viewer'];
    const live = roles.filter((role) => isLive(binding('company'), { ...CA, role }));
    expect(live).toEqual(['ca_admin', 'ca_staff']);
  });
});

describe('key resolution', () => {
  it('spells a combo the way the registry does', () => {
    expect(comboOf({ key: 'g', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe('Alt+G');
    expect(comboOf({ key: 'k', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false })).toBe('Ctrl+K');
    expect(comboOf({ key: '/', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe('/');
    expect(comboOf({ key: 'F1', altKey: false, ctrlKey: false, metaKey: false, shiftKey: true })).toBe('Shift+F1');
    expect(comboOf({ key: 'F1', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe('F1');
    // Shift+A is just "A" — the shift is how you get the letter, not a modifier.
    expect(comboOf({ key: 'A', altKey: false, ctrlKey: false, metaKey: false, shiftKey: true })).toBe('A');
    // Neither is "?", which is how a real keyboard delivers Shift+/. Spelling the
    // shift would leave the legend advertising a key nothing can press.
    expect(comboOf({ key: '?', altKey: false, ctrlKey: false, metaKey: false, shiftKey: true })).toBe('?');
    // An AltGr layout hands back a composed character for Alt+G; the physical key
    // in event.code is what the registry means.
    expect(comboOf({ key: '←', code: 'KeyG', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(
      'Alt+G',
    );
    expect(comboOf({ key: 'F8', code: 'F8', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe('F8');
    // The DOM says "Escape", the legend says Esc, and the registry has to agree with
    // the legend or the exit key silently does nothing.
    expect(comboOf({ key: 'Escape', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe('Esc');
    // Automation harnesses and some layouts hand back "/" with shiftKey set rather
    // than "?". Both are the legend; the bare slash has to stay the palette.
    expect(comboOf({ key: '/', altKey: false, ctrlKey: false, metaKey: false, shiftKey: true })).toBe('?');
  });

  it('resolves each documented combo to its binding', () => {
    const event = (key: string, mods: Partial<{ alt: boolean; ctrl: boolean; shift: boolean }> = {}) => ({
      key,
      altKey: Boolean(mods.alt),
      ctrlKey: Boolean(mods.ctrl),
      metaKey: false,
      shiftKey: Boolean(mods.shift),
    });
    expect(findBinding(event('g', { alt: true }), FIRM)?.id).toBe('go-to');
    expect(findBinding(event('k', { ctrl: true }), FIRM)?.id).toBe('go-to');
    expect(findBinding(event('/'), FIRM)?.id).toBe('go-to');
    expect(findBinding(event('g', { ctrl: true }), FIRM)?.id).toBe('switch-to');
    expect(findBinding(event('F1', { shift: true }), FIRM)?.id).toBe('legend');
    expect(findBinding(event('?'), FIRM)?.id).toBe('legend');
    expect(findBinding(event('?', { shift: true }), FIRM)?.id).toBe('legend');
    expect(findBinding(event('/', { shift: true }), FIRM)?.id).toBe('legend');
    expect(findBinding(event('F1'), FIRM)).toBeNull();
    expect(findBinding(event('F8'), FIRM)?.id).toBe('voucher-sales');
    expect(findBinding(event('F8'), INSIDE)?.id).toBe('voucher-sales');
    expect(findBinding(event('F8'), CA)).toBeNull();
    expect(findBinding(event('F2', { alt: true }), INSIDE)?.id).toBe('period');
    expect(findBinding(event('F3'), CA)?.id).toBe('company');
    expect(findBinding(event('F3'), FIRM)).toBeNull();
  });

  it('leaves typing alone and honours a component that already took the key', () => {
    const input = { tagName: 'INPUT' } as unknown as EventTarget;
    expect(isTypingTarget(input)).toBe(true);
    const div = { tagName: 'DIV' } as unknown as EventTarget;
    expect(isTypingTarget(div)).toBe(false);
    const base = { key: '/', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: input };
    expect(findBinding(base, FIRM)).toBeNull();
    // Escape is the one key that works inside a field, because the ladder needs it.
    expect(findBinding({ ...base, key: 'Escape' }, FIRM)?.id).toBe('escape');
    expect(findBinding({ ...base, key: 'g', altKey: true, defaultPrevented: true }, FIRM)).toBeNull();
  });
});

describe('the legend and the palette', () => {
  it('prints the legend out of the bindings and nothing else (TC-010)', () => {
    const rows = legendRows(FIRM);
    const keyed = liveBindings(FIRM).filter((row) => row.keys.length > 0);
    expect(rows).toHaveLength(keyed.length);
    for (const row of rows) {
      const source = keyed.find((binding) => binding.keys.join(' / ') === row.keys);
      expect(source, `legend row ${row.keys} has no binding behind it`).toBeTruthy();
    }
    // A viewer's legend must not advertise a key that does nothing for them.
    expect(legendRows(VIEWER).some((row) => row.keys === 'F8')).toBe(false);
    expect(legendRows(CA).some((row) => row.keys === 'F8')).toBe(false);
  });

  it('substitutes the firm and refuses to guess one on the CA console', () => {
    expect(resolveHref('/firm/{code}/reports/cash', FIRM)).toBe('/firm/acme/reports/cash');
    expect(resolveHref('/firm/{code}/reports/cash', CA)).toBeNull();
    expect(resolveHref('/ca/users', CA)).toBe('/ca/users');
  });

  it('filters on words, on the key itself, and ranks the closest first', () => {
    const entries = paletteEntries(FIRM);
    expect(searchPalette(entries, '').length).toBe(entries.length);
    expect(searchPalette(entries, 'cash')[0].label).toBe('Cash book');
    expect(searchPalette(entries, 'new voucher').map((row) => row.id)).toContain('new-voucher');
    expect(searchPalette(entries, 'f8').map((row) => row.id)).toContain('voucher-sales');
    expect(searchPalette(entries, 'zzz')).toEqual([]);
  });

  it('groups what is left in the registry order and drops the empty groups', () => {
    // "book" matches the Day book (Company) and the cash/bank books (Reports), and
    // the palette must print Company before Reports because that is the registry's
    // order — not alphabetical, not insertion order of the filter results.
    const grouped = groupPalette(searchPalette(paletteEntries(FIRM), 'book'));
    expect(grouped.map((row) => row.group)).toEqual(['Company', 'Reports']);
    expect(grouped.map((row) => row.entries.length)).toEqual([1, 2]);
    const all = groupPalette(paletteEntries(FIRM));
    const order = all.map((row) => row.group);
    expect(order).toEqual(KEY_GROUPS.filter((group) => order.includes(group)));
    expect(all.every((row) => row.entries.length > 0)).toBe(true);
  });

  it('gives every palette entry a route or an overlay, never a dead row', () => {
    for (const entry of paletteEntries(FIRM)) {
      const navigable = entry.action === 'navigate';
      if (navigable) expect(entry.href, `${entry.id} navigates nowhere`).toBeTruthy();
      else expect(entry.href).toBeNull();
    }
  });
});
