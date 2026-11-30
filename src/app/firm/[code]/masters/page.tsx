// Masters (blueprint ch16, R1 slice): the 13-group chart, ledgers, stock
// items and units with create forms. System ledgers (GST heads, Round Off,
// Cash, bank, capital) are seeded and never hidden — vouchers depend on them.
// R-021/R-022: every ledger also carries its usage (postings, vouchers, last
// movement) so a CA can see at a glance which masters are still live.
import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { accountGroups, items, ledgers, units } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import { ledgerUsage } from '@/lib/domain/books';
import { createItemAction, createLedgerAction, createUnitAction } from '../actions';
import { LEDGER_GROUP_LABEL, type LedgerGroup } from '@/lib/domain/types';
import { INDIAN_STATES } from '@/lib/domain/states';
import { allowedRates } from '@/lib/domain/gst';
import { fyBounds, formatDate, todayLocal } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import ReportNav from '@/components/ReportNav';

export default async function MastersPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ error?: string; ok?: string; view?: string; q?: string }>;
}) {
  const { code } = await params;
  const { error, ok, view, q } = await searchParams;
  const { user, firm } = await requireFirmAccess(code);
  const writable = user.role !== 'firm_viewer';

  const groups = await db
    .select()
    .from(accountGroups)
    .where(eq(accountGroups.clientFirmId, firm.id))
    .orderBy(accountGroups.id);
  const ledgerRows = await db
    .select()
    .from(ledgers)
    .where(eq(ledgers.clientFirmId, firm.id))
    .orderBy(ledgers.name);
  const unitRows = await db.select().from(units).where(eq(units.clientFirmId, firm.id)).orderBy(units.name);
  const itemRows = await db
    .select()
    .from(items)
    .where(eq(items.clientFirmId, firm.id))
    .orderBy(items.name);

  // R-021 usage comes off the projection, i.e. off the postings that actually
  // exist — a cancelled voucher is not usage, so "last used" survives a cancel.
  const dataset = await projectDataset(firm.id);
  const usageById = new Map(ledgerUsage(dataset).map((row) => [row.ledgerId, row]));
  const fy = fyBounds(todayLocal());

  /** live = moved in the current FY · dormant = used earlier only · never = no
   *  posting and no opening balance (R-022 hygiene list). */
  function usageState(ledgerId: number): 'live' | 'dormant' | 'never' {
    const usage = usageById.get(ledgerId);
    if (!usage) return 'never';
    if (usage.postings === 0) return usage.hasOpening ? 'dormant' : 'never';
    return (usage.lastUsed ?? '') >= fy.from ? 'live' : 'dormant';
  }

  const needle = (q ?? '').trim().toLowerCase();
  const visibleLedgers = ledgerRows.filter((ledger) => {
    if (needle && !`${ledger.name} ${ledger.alias ?? ''} ${ledger.gstin ?? ''}`.toLowerCase().includes(needle)) {
      return false;
    }
    if (view === 'unused') return usageState(ledger.id) !== 'live';
    if (view === 'gstin') return Boolean(ledger.gstin);
    return true;
  });
  const neverCount = ledgerRows.filter((ledger) => usageState(ledger.id) === 'never').length;
  const dormantCount = ledgerRows.filter((ledger) => usageState(ledger.id) === 'dormant').length;
  const gstinCount = ledgerRows.filter((ledger) => ledger.gstin).length;

  const viewHref = (next: string) => {
    const search = new URLSearchParams();
    if (next !== 'all') search.set('view', next);
    if (needle) search.set('q', needle);
    const suffix = search.toString();
    return `/firm/${code}/masters${suffix ? `?${suffix}` : ''}`;
  };

  const unitNameById = new Map(unitRows.map((u) => [u.id, u.name]));
  const ledgerCountByGroup = new Map<string, number>();
  for (const ledger of ledgerRows) {
    ledgerCountByGroup.set(ledger.group, (ledgerCountByGroup.get(ledger.group) ?? 0) + 1);
  }
  const rates = allowedRates(todayLocal());

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Masters</h1>
          <p className="muted">
            {ledgerRows.length} ledgers · {itemRows.length} items · {unitRows.length} units ·{' '}
            {gstinCount} ledgers carry a GSTIN
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/reports/group`}>
            Group summary
          </Link>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}
      {ok ? <div className="ok-box">{ok}</div> : null}

      <ReportNav code={code} active="/masters" />

      <nav className="chips" aria-label="Ledger filter">
        <Link className={view && view !== 'all' ? 'chip' : 'chip active'} href={viewHref('all')}>
          All ledgers
        </Link>
        <Link className={view === 'unused' ? 'chip active' : 'chip'} href={viewHref('unused')}>
          Not live this FY ({neverCount + dormantCount})
        </Link>
        <Link className={view === 'gstin' ? 'chip active' : 'chip'} href={viewHref('gstin')}>
          With GSTIN ({gstinCount})
        </Link>
      </nav>

      <form method="get" style={{ maxWidth: 340, marginBottom: 12 }}>
        <input type="hidden" name="view" value={view ?? ''} />
        <label>
          Search masters
          <input name="q" defaultValue={q ?? ''} placeholder="name, alias or GSTIN" />
        </label>
        <button type="submit" style={{ marginTop: 6 }}>
          Search
        </button>
      </form>

      {neverCount + dormantCount > 0 ? (
        <p className="small muted">
          R-022 hygiene: {neverCount} ledger{neverCount === 1 ? '' : 's'} never used and{' '}
          {dormantCount} dormant{dormantCount === 1 ? '' : 's'} before {formatDate(fy.from)}. Unused masters are
          harmless in the books but they clutter the voucher entry lists — deactivate rather than delete once a
          ledger has been used, because postings reference it.
        </p>
      ) : null}

      <div className="card" style={{ marginBottom: 14 }}>
        <table>
          <thead>
            <tr>
              <th>Group</th>
              <th>Nature</th>
              <th className="num">Ledgers</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.id}>
                <td>
                  {LEDGER_GROUP_LABEL[group.group as LedgerGroup] ?? group.name}
                  {group.isSystem ? <span className="badge">system</span> : null}
                </td>
                <td className="small muted">{group.name}</td>
                <td className="num">{ledgerCountByGroup.get(group.group) ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid2">
        <section>
          <h2>
            Ledgers{' '}
            <span className="small muted">
              {visibleLedgers.length} of {ledgerRows.length}
            </span>
          </h2>
          <div className="card table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Group</th>
                  <th className="num">Opening</th>
                  <th className="num">Postings</th>
                  <th>Last used</th>
                  <th>GSTIN</th>
                </tr>
              </thead>
              <tbody>
                {visibleLedgers.map((ledger) => {
                  const usage = usageById.get(ledger.id);
                  const state = usageState(ledger.id);
                  return (
                    <tr key={ledger.id}>
                      <td>
                        {ledger.name}
                        {ledger.alias && ledger.alias !== ledger.name ? (
                          <span className="small muted"> · {ledger.alias}</span>
                        ) : null}
                        {ledger.isSystem ? <span className="badge">system</span> : null}
                        {state === 'never' ? <span className="badge warn">never used</span> : null}
                        {state === 'dormant' ? <span className="badge">dormant</span> : null}
                      </td>
                      <td className="small muted">{LEDGER_GROUP_LABEL[ledger.group as LedgerGroup] ?? ledger.group}</td>
                      <td className="num">
                        {ledger.openingBalance > 0
                          ? `${formatAmount(ledger.openingBalance)} ${ledger.openingIsCredit ? 'Cr' : 'Dr'}`
                          : '—'}
                      </td>
                      <td className="num">
                        {usage && usage.postings > 0 ? (
                          <Link href={`/firm/${code}/reports?from=${fy.from}&to=${fy.to}&ledger=${ledger.id}`}>
                            {usage.postings}
                          </Link>
                        ) : (
                          '—'
                        )}
                        {usage && usage.postings > 0 ? (
                          <span className="small muted"> ({usage.vouchers})</span>
                        ) : null}
                      </td>
                      <td className="small muted">
                        {usage?.lastUsed ? formatDate(usage.lastUsed) : '—'}
                        {usage?.firstUsed && usage.firstUsed !== usage.lastUsed ? (
                          <span className="small muted"> ← {formatDate(usage.firstUsed)}</span>
                        ) : null}
                      </td>
                      <td className="small muted">{ledger.gstin ?? '—'}</td>
                    </tr>
                  );
                })}
                {visibleLedgers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted">
                      No ledger matches this filter.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {writable ? (
            <div className="card" style={{ marginTop: 12 }}>
              <h2>Create ledger</h2>
              <form action={createLedgerAction} className="stack">
                <input type="hidden" name="code" value={code} />
                <label>
                  Name
                  <input name="name" required placeholder="e.g. Reliance Industries" />
                </label>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    Group
                    <select name="groupId" required>
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {LEDGER_GROUP_LABEL[group.group as LedgerGroup] ?? group.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Registration
                    <select name="registrationType" defaultValue="unregistered">
                      <option value="regular">Regular</option>
                      <option value="composition">Composition</option>
                      <option value="unregistered">Unregistered</option>
                      <option value="consumer">Consumer</option>
                    </select>
                  </label>
                </div>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    Opening balance (₹)
                    <input name="openingBalance" type="number" step="0.01" defaultValue="0" />
                  </label>
                  <label style={{ flexDirection: 'row', alignItems: 'center', display: 'flex', gap: 6, marginTop: 18 }}>
                    <input name="openingIsCredit" type="checkbox" style={{ width: 'auto' }} />
                    Opening is credit
                  </label>
                </div>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    GSTIN (optional)
                    <input name="gstin" placeholder="27ABCDE1234F1Z5" />
                  </label>
                  <label>
                    State
                    <select name="stateCode" defaultValue="">
                      <option value="">—</option>
                      {INDIAN_STATES.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.code} — {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button type="submit" className="primary">
                  Create ledger
                </button>
              </form>
            </div>
          ) : null}
        </section>

        <section>
          <h2>Stock items</h2>
          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Unit</th>
                  <th>HSN</th>
                  <th className="num">GST%</th>
                  <th className="num">Opening</th>
                </tr>
              </thead>
              <tbody>
                {itemRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted">
                      No items yet.
                    </td>
                  </tr>
                ) : (
                  itemRows.map((item) => (
                    <tr key={item.id}>
                      <td>{item.name}</td>
                      <td>{item.unitId ? (unitNameById.get(item.unitId) ?? '—') : '—'}</td>
                      <td className="small muted">{item.hsn ?? '—'}</td>
                      <td className="num">{item.gstRate}%</td>
                      <td className="num">
                        {item.openingQty > 0 ? `${item.openingQty} @ ${formatAmount(item.openingRate)}` : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {writable ? (
            <div className="card" style={{ marginTop: 12 }}>
              <h2>Create item</h2>
              <form action={createItemAction} className="stack">
                <input type="hidden" name="code" value={code} />
                <label>
                  Name
                  <input name="name" required placeholder="e.g. LED TV 43 inch" />
                </label>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    Unit
                    <select name="unitId" defaultValue="">
                      <option value="">—</option>
                      {unitRows.map((unit) => (
                        <option key={unit.id} value={unit.id}>
                          {unit.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    HSN
                    <input name="hsn" placeholder="8528" />
                  </label>
                </div>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    GST rate
                    <select name="gstRate" defaultValue="18">
                      {rates.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate}%
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Cess %
                    <input name="cessRate" type="number" step="any" min="0" defaultValue="0" />
                  </label>
                </div>
                <div className="row-grid" style={{ maxWidth: 'none' }}>
                  <label>
                    Opening qty
                    <input name="openingQty" type="number" step="any" defaultValue="0" />
                  </label>
                  <label>
                    Opening rate (₹)
                    <input name="openingRate" type="number" step="0.01" defaultValue="0" />
                  </label>
                </div>
                <button type="submit" className="primary">
                  Create item
                </button>
              </form>
            </div>
          ) : null}

          <h2 style={{ marginTop: 18 }}>Units</h2>
          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>UQC</th>
                </tr>
              </thead>
              <tbody>
                {unitRows.map((unit) => (
                  <tr key={unit.id}>
                    <td>{unit.name}</td>
                    <td className="small muted">{unit.uqc ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {writable ? (
            <form action={createUnitAction} className="row-grid" style={{ marginTop: 12 }}>
              <input type="hidden" name="code" value={code} />
              <label>
                Unit name
                <input name="name" required placeholder="e.g. Litre" />
              </label>
              <label>
                UQC code (GST portal)
                <input name="uqc" placeholder="LTR" />
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">
                  Create unit
                </button>
              </div>
            </form>
          ) : null}
        </section>
      </div>
    </div>
  );
}
