'use client';

// UI-020 Go To · UI-012 Switch To · UI-021 legend — blueprint §13, SPEC-120.
//
// One listener, one registry, no second source of truth. The dispatcher asks
// `findBinding()` (src/lib/domain/keys.ts) what a key means here; the legend and
// the palette read the same array, so the help screen cannot advertise a key the
// app does not bind, and a bound key cannot go missing from the help.
//
// Resolution order is §13's: a component that already took the key
// (`preventDefault`) wins, then screen-scoped bindings, then global ones. That is
// why this listener sits on `window` in the bubble phase — React delegates its own
// handlers to the root container, which is inside it, so an input that swallowed
// the key has already had its turn by the time we are asked.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ROLE_LABEL, type Role } from '@/lib/domain/types';
import { addDays, fyBounds, isoDateOr, monthBounds, todayLocal } from '@/lib/domain/date';
import {
  KEY_BINDINGS,
  UNBOUND_KEYS,
  UNBOUND_VOUCHER_TYPES,
  findBinding,
  groupPalette,
  isLive,
  legendRows,
  paletteEntries,
  resolveHref,
  searchPalette,
  type KeyBinding,
  type KeyContext,
  type PaletteEntry,
} from '@/lib/domain/keys';

type Overlay = 'palette' | 'switch' | 'legend' | null;
type SwitchTab = 'company' | 'period';
interface Range {
  from: string;
  to: string;
}
interface CompanyOption {
  code: string;
  name: string;
  gstin: string | null;
  pinned: boolean;
}

const RECENTS_KEY = 'nexora.goto.recents';
const RECENTS_LIMIT = 4;

/** The status-bar chips. Curated rather than "all of them": a bar listing thirteen
 *  keys is a legend taped to the bottom of the screen, and the legend is already one
 *  press away. */
const CHIP_IDS = [
  'switch-to',
  'voucher-sales',
  'voucher-purchase',
  'voucher-receipt',
  'voucher-payment',
  'voucher-contra',
  'voucher-journal',
  'escape',
];

/** Screens that read `from`/`to`. Anything else gets an honest "this screen has no
 *  period" instead of a query string the page will ignore. */
const PERIOD_SCREENS = ['/reports', '/reports/cash', '/reports/bank', '/reports/group', '/reports/register'];

function addMonthsISO(iso: string, months: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const total = month - 1 + months;
  const y = year + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

/** India's financial-year quarters (Apr–Jun is Q1) — what a QRMP period means, not
 *  the calendar quarter the Date API would hand back. */
function fyQuarter(today: string, back = 0): Range {
  const monthOf = Number(today.slice(5, 7));
  const index = Math.floor(((monthOf - 4 + 12) % 12) / 3) - back;
  const from = addMonthsISO(fyBounds(today).from, index * 3);
  return { from, to: addDays(addMonthsISO(from, 3), -1) };
}

export default function KeyShell({ role }: { role: Role }) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [tab, setTab] = useState<SwitchTab>('period');
  const [companyQuery, setCompanyQuery] = useState('');
  const [companies, setCompanies] = useState<CompanyOption[] | null>(null);
  const [companiesError, setCompaniesError] = useState<string | null>(null);
  const [recents, setRecents] = useState<string[]>([]);
  const [period, setPeriod] = useState<Range>({ from: '', to: '' });
  const gotoInput = useRef<HTMLInputElement>(null);
  const companyInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const loadingCompanies = useRef(false);

  const firmCode = useMemo(() => /^\/firm\/([^/]+)/.exec(pathname)?.[1] ?? null, [pathname]);
  const ctx = useMemo<KeyContext>(() => ({ firmCode, role, path: pathname }), [firmCode, role, pathname]);
  const caSide = role === 'ca_admin' || role === 'ca_staff';
  const today = useMemo(() => todayLocal(), []);
  const fyDefaults = useMemo<Range>(() => ({ from: fyBounds(today).from, to: today }), [today]);

  const openPalette = useCallback(() => {
    setQuery('');
    setCursor(0);
    setOverlay((current) => (current === 'palette' ? null : 'palette'));
  }, []);

  const loadCompanies = useCallback(() => {
    if (loadingCompanies.current || companies || companiesError) return;
    loadingCompanies.current = true;
    fetch('/api/ca/companies', { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { companies?: CompanyOption[]; error?: string } | null;
        loadingCompanies.current = false;
        if (!res.ok || !body?.companies) {
          setCompaniesError(body?.error ?? 'The company list could not be read.');
          return;
        }
        setCompanies(body.companies);
      })
      .catch(() => {
        loadingCompanies.current = false;
        setCompaniesError('The server is not reachable — open the company grid instead.');
      });
  }, [companies, companiesError]);

  const openSwitch = useCallback(
    (which?: SwitchTab) => {
      const params = new URLSearchParams(window.location.search);
      setPeriod({ from: isoDateOr(params.get('from'), fyDefaults.from), to: isoDateOr(params.get('to'), fyDefaults.to) });
      // Never open a tab that has nothing in it: a client login has one company, and
      // a CA standing on the console has no period in scope yet.
      const want = which ?? (firmCode && !caSide ? 'period' : 'company');
      const next: SwitchTab = want === 'company' && !caSide ? 'period' : want === 'period' && !firmCode ? 'company' : want;
      if (caSide) loadCompanies();
      setCompanyQuery('');
      setTab(next);
      setOverlay('switch');
    },
    [caSide, firmCode, fyDefaults, loadCompanies],
  );

  /** The escape ladder, rung by rung: overlay → parent screen → gateway → stop. It
   *  never signs out and never leaves the app: a CA who taps Esc mid-entry must not
   *  lose the session with the draft still on the screen. */
  const climb = useCallback(() => {
    const segments = pathname.split('/').filter(Boolean);
    if (segments[0] === 'firm' && segments.length >= 3) {
      router.push(`/${segments.slice(0, segments.length === 3 ? 2 : 3).join('/')}`);
      return;
    }
    if (segments[0] === 'ca' && segments.length > 1) router.push('/ca');
    // One rung left for a CA: the practice console they opened the books from. A
    // client login stops here — this dashboard is their gateway, and there is no
    // /ca above it.
    else if (segments[0] === 'firm' && segments.length === 2 && caSide) router.push('/ca');
  }, [caSide, pathname, router]);

  const applyCompany = useCallback(
    (code: string) => {
      setOverlay(null);
      if (code === firmCode) return;
      // Context change, not navigation: inside a firm, the screen you are reading —
      // with its filters — is the screen you keep reading, in another company's
      // books. On the console there is no screen to preserve, so land on the gateway.
      if (firmCode) router.push(`${pathname.replace(/^\/firm\/[^/]+/, `/firm/${code}`)}${window.location.search}`);
      else router.push(`/firm/${code}`);
    },
    [firmCode, pathname, router],
  );

  const goPeriod = useCallback(
    (range: Range) => {
      setPeriod(range);
      setOverlay(null);
      if (!firmCode) return;
      const params = new URLSearchParams(window.location.search);
      params.set('from', range.from);
      params.set('to', range.to);
      const inScope = PERIOD_SCREENS.some((screen) => pathname === `/firm/${firmCode}${screen}`);
      // A screen without a period gets the report that does have one, rather than a
      // query string that would sit there doing nothing.
      router.push(inScope ? `${pathname}?${params.toString()}` : `/firm/${firmCode}/reports?${params.toString()}`);
    },
    [firmCode, pathname, router],
  );

  const remember = useCallback((id: string) => {
    setRecents((prev) => {
      const next = [id, ...prev.filter((row) => row !== id)].slice(0, 12);
      try {
        window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        // Private mode or storage disabled: recents are a nicety, not a feature.
      }
      return next;
    });
  }, []);

  const dispatch = useCallback(
    (binding: KeyBinding) => {
      switch (binding.action) {
        case 'palette.open':
          openPalette();
          break;
        case 'switch.open':
          openSwitch();
          break;
        case 'company.open':
          openSwitch('company');
          break;
        case 'period.open':
          openSwitch('period');
          break;
        case 'legend.open':
          setOverlay('legend');
          break;
        case 'overlay.close':
          climb();
          break;
        case 'navigate': {
          const href = resolveHref(binding.href, ctx);
          if (!href) return;
          remember(binding.id);
          setOverlay(null);
          router.push(href);
          break;
        }
      }
    },
    [climb, ctx, openPalette, openSwitch, remember, router],
  );

  const activate = useCallback(
    (entry: PaletteEntry) => {
      remember(entry.id);
      if (entry.action === 'navigate' && entry.href) {
        setOverlay(null);
        router.push(entry.href);
        return;
      }
      const source = KEY_BINDINGS.find((binding) => binding.id === entry.id);
      if (source) dispatch(source);
      else setOverlay(null);
    },
    [dispatch, remember, router],
  );

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(RECENTS_KEY);
      if (!stored) return;
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) setRecents(parsed.filter((id) => typeof id === 'string'));
    } catch {
      // an unreadable entry is not worth a message
    }
  }, []);

  useEffect(() => {
    function onKeydown(event: KeyboardEvent) {
      // Cmd+anything is Tier C (§13.3): the macOS window manager takes it before the
      // page sees it, so binding it would ship a shortcut that works on Windows and
      // silently does nothing on a Mac.
      if (event.metaKey) return;
      const binding = findBinding(event, ctx);
      if (!binding) return;
      // An open overlay owns the keyboard. Esc still reaches us, because closing the
      // overlay is the first rung of the ladder and has to work from inside the
      // palette's own field.
      if (overlay) {
        if (binding.action === 'overlay.close') {
          event.preventDefault();
          setOverlay(null);
        }
        return;
      }
      event.preventDefault();
      dispatch(binding);
    }
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, [ctx, dispatch, overlay]);

  useEffect(() => {
    if (overlay === 'palette') gotoInput.current?.focus();
    if (overlay === 'switch' && tab === 'company') companyInput.current?.focus();
  }, [overlay, tab]);

  const entries = useMemo(() => paletteEntries(ctx), [ctx]);

  const sections = useMemo(() => {
    const filtered = searchPalette(entries, query);
    if (query.trim()) return groupPalette(filtered);
    const byId = new Map(filtered.map((entry) => [entry.id, entry]));
    const recent = recents
      .map((id) => byId.get(id))
      .filter((entry): entry is PaletteEntry => Boolean(entry))
      .slice(0, RECENTS_LIMIT);
    return [
      ...(recent.length ? [{ group: 'Recent', entries: recent }] : []),
      ...groupPalette(filtered),
    ];
  }, [entries, query, recents]);

  const flat = useMemo(() => sections.flatMap((section) => section.entries), [sections]);

  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(flat.length - 1, 0)));
  }, [flat.length]);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, flat]);

  const visibleCompanies = useMemo(() => {
    const needle = companyQuery.trim().toLowerCase();
    if (!needle) return companies ?? [];
    return (companies ?? []).filter((firm) => `${firm.name} ${firm.code} ${firm.gstin ?? ''}`.toLowerCase().includes(needle));
  }, [companies, companyQuery]);

  const chips = useMemo(
    () =>
      CHIP_IDS.map((id) => KEY_BINDINGS.find((binding) => binding.id === id))
        .filter((binding): binding is KeyBinding => Boolean(binding && binding.keys.length && isLive(binding, ctx)))
        .map((binding) => ({ key: binding.keys[0], label: binding.label, binding })),
    [ctx],
  );

  const legend = useMemo(() => legendRows(ctx), [ctx]);
  const periodHere = firmCode ? PERIOD_SCREENS.some((screen) => pathname === `/firm/${firmCode}${screen}`) : false;

  const onPaletteKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // The palette claims the arrows by preventing their default, so the dispatcher
    // sees `defaultPrevented` and stands down. That is the focused-component-first
    // rule of SPEC-120, in three lines.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!flat.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setCursor((current) => (current + step + flat.length) % flat.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const entry = flat[cursor];
      if (entry) activate(entry);
    }
  };

  const quickPicks = useMemo(
    () => [
      { label: 'This FY to date', range: { from: fyBounds(today).from, to: today } },
      { label: 'Full FY', range: fyBounds(today) },
      { label: 'This month', range: monthBounds(today, 0) },
      { label: 'Last month', range: monthBounds(today, -1) },
      { label: 'This FY quarter', range: fyQuarter(today) },
      { label: 'Last FY quarter', range: fyQuarter(today, 1) },
    ],
    [today],
  );

  return (
    <>
      <div className="keybar" role="toolbar" aria-label="Keyboard shortcuts">
        <button type="button" className="keybar-btn" onClick={openPalette}>
          Go To <kbd>Alt+G</kbd>
        </button>
        {caSide ? (
          <button type="button" className="keybar-btn" onClick={() => openSwitch('company')}>
            Switch company <kbd>F3</kbd>
          </button>
        ) : null}
        {firmCode ? (
          <button type="button" className="keybar-btn" onClick={() => openSwitch('period')}>
            Period <kbd>Alt+F2</kbd>
          </button>
        ) : null}
        <span className="keybar-chips">
          {chips.map((chip) => (
            <button key={chip.key} type="button" className="keychip" onClick={() => dispatch(chip.binding)} title={chip.label}>
              <kbd>{chip.key}</kbd>
              {chip.label}
            </button>
          ))}
        </span>
        <button type="button" className="keybar-btn" onClick={() => setOverlay('legend')}>
          Keys <kbd>Shift+F1</kbd>
        </button>
      </div>

      {overlay ? <div className="key-scrim" onClick={() => setOverlay(null)} aria-hidden="true" /> : null}

      {overlay === 'palette' ? (
        <div className="key-modal palette" role="dialog" aria-modal="true" aria-label="Go To">
          <input
            ref={gotoInput}
            className="key-search"
            value={query}
            placeholder="Go to — type a screen, a report, or a key like F8"
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={onPaletteKey}
            spellCheck={false}
            autoComplete="off"
          />
          <div className="key-list" ref={listRef}>
            {flat.length === 0 ? (
              <p className="key-empty">
                Nothing matches “{query}”. The palette offers only what this login can reach —{' '}
                <button type="button" className="linklike" onClick={() => setOverlay('legend')}>
                  see every key
                </button>
                .
              </p>
            ) : null}
            {sections.map((section) => (
              <div key={section.group} className="key-group">
                <div className="key-group-head">{section.group}</div>
                {section.entries.map((entry) => {
                  const index = flat.indexOf(entry);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={index === cursor ? 'key-row active' : 'key-row'}
                      data-active={index === cursor ? 'true' : 'false'}
                      onMouseEnter={() => setCursor(index)}
                      onClick={() => activate(entry)}
                    >
                      <span>{entry.label}</span>
                      <span className="key-row-keys">
                        {entry.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="key-modal-foot">
            <span>↑↓ move · Enter open · Esc close</span>
            <span className="muted">
              {ROLE_LABEL[role] ?? role}
              {firmCode ? ` · ${firmCode}` : ' · practice'}
            </span>
          </div>
        </div>
      ) : null}

      {overlay === 'switch' ? (
        <div className="key-modal switch" role="dialog" aria-modal="true" aria-label="Switch To">
          <div className="key-tabs">
            {caSide ? (
              <button
                type="button"
                className={tab === 'company' ? 'key-tab active' : 'key-tab'}
                onClick={() => {
                  setTab('company');
                  loadCompanies();
                }}
              >
                Company
              </button>
            ) : null}
            {firmCode ? (
              <button type="button" className={tab === 'period' ? 'key-tab active' : 'key-tab'} onClick={() => setTab('period')}>
                Period
              </button>
            ) : null}
          </div>

          {tab === 'company' ? (
            <div className="key-body">
              <input
                ref={companyInput}
                className="key-search"
                value={companyQuery}
                placeholder="Filter companies by name, code or GSTIN"
                onChange={(event) => setCompanyQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    const first = visibleCompanies[0];
                    if (first) applyCompany(first.code);
                  }
                }}
                spellCheck={false}
                autoComplete="off"
              />
              <div className="key-list">
                {companiesError ? <p className="key-empty">{companiesError}</p> : null}
                {!companies && !companiesError ? <p className="key-empty">Loading the practice…</p> : null}
                {companies && visibleCompanies.length === 0 ? <p className="key-empty">No company matches that.</p> : null}
                {visibleCompanies.map((firm) => (
                  <button
                    key={firm.code}
                    type="button"
                    className={firm.code === firmCode ? 'key-row active' : 'key-row'}
                    onClick={() => applyCompany(firm.code)}
                  >
                    <span>
                      {firm.pinned ? '★ ' : ''}
                      {firm.name}
                      <span className="muted small"> · {firm.code}</span>
                    </span>
                    <span className="key-row-keys muted small">{firm.gstin ?? 'no GSTIN'}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="key-body">
              <div className="row-grid" style={{ alignItems: 'end' }}>
                <label>
                  From
                  <input type="date" value={period.from} onChange={(event) => setPeriod({ from: event.target.value, to: period.to })} />
                </label>
                <label>
                  To
                  <input type="date" value={period.to} onChange={(event) => setPeriod({ from: period.from, to: event.target.value })} />
                </label>
                <div>
                  <button type="button" className="primary" onClick={() => goPeriod(period)}>
                    Apply period
                  </button>
                </div>
              </div>
              <div className="key-quick">
                {quickPicks.map((pick) => (
                  <button key={pick.label} type="button" className="chip" onClick={() => goPeriod(pick.range)}>
                    {pick.label}
                  </button>
                ))}
              </div>
              <p className="small muted">
                {periodHere
                  ? 'Rewrites from/to on this screen and keeps every other filter you set — the period is context, not navigation.'
                  : `This screen has no period of its own, so applying opens ${firmCode ? `/firm/${firmCode}/reports` : 'the trial balance'} on these dates.`}
              </p>
            </div>
          )}
          <div className="key-modal-foot">
            <span>Esc close · Enter first result</span>
            <span className="muted">{companies ? `${companies.length} companies in the practice` : ' '}</span>
          </div>
        </div>
      ) : null}

      {overlay === 'legend' ? (
        <div className="key-modal legend" role="dialog" aria-modal="true" aria-label="Shortcut legend">
          <div className="key-list">
            <table className="grid">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>What it does</th>
                  <th>Tier</th>
                </tr>
              </thead>
              <tbody>
                {legend.map((row) => (
                  <tr key={row.keys}>
                    <td className="nowrap">
                      {row.keys.split(' / ').map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </td>
                    <td>
                      {row.label}
                      {row.note ? <div className="small muted">{row.note}</div> : null}
                    </td>
                    <td>
                      <span className={`badge ${row.tier === 'A' ? 'ok' : 'warn'}`}>{row.tier}</span>
                    </td>
                  </tr>
                ))}
                {UNBOUND_VOUCHER_TYPES.map((row) => (
                  <tr key={row.key}>
                    <td className="nowrap">
                      <s>
                        <kbd>{row.key}</kbd>
                      </s>
                    </td>
                    <td className="muted">
                      {row.type.replace('_', ' ')} — not available. {row.reason}
                    </td>
                    <td>
                      <span className="badge">not bound</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted">
              Tier A is ours unconditionally. Tier B is bound but shared with the browser, so the same route is
              always on a menu and in this palette — a key is never the only way. Never bound, because the browser
              or the OS keeps them: {UNBOUND_KEYS.map((row) => row.key).join('; ')}.
            </p>
          </div>
          <div className="key-modal-foot">
            <span>Esc close</span>
            <span className="muted">Generated from the live bindings for {ROLE_LABEL[role] ?? role}.</span>
          </div>
        </div>
      ) : null}
    </>
  );
}
