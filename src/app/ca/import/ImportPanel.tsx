'use client';

// CA console — migrate a BUSY .DAT or a Tally XML export into a new client firm (§11.3,
// F-11). The screen never posts anything on its own: the file is parsed and shown first,
// and the CA has to read the preview before the Import button becomes available. The
// rupee column that matters is the delta — legacy maths versus the Nexora GST engine —
// because that is the number a client will ask about six months from now.
import { useMemo, useRef, useState } from 'react';
import { INDIAN_STATES } from '@/lib/domain/states';

interface Issue {
  severity: 'error' | 'warning';
  where: string;
  message: string;
}

interface Preview {
  source: 'busy' | 'tally';
  filename: string | null;
  company: { name?: string; gstin?: string; pan?: string; stateCode?: string; booksBeginFrom?: string; financialYear?: string };
  stateCode: string;
  isUtgst: boolean;
  stats: { rows: number; skipped: number; delimiter?: string };
  summary: {
    counts: { ledgers: number; items: number; units: number; vouchers: number; skippedRows: number };
    byType: { type: string; label: string; count: number; taxable: number; tax: number }[];
    sourceTax: number;
    projectedTax: number;
    taxDelta: number;
    errors: number;
    warnings: number;
  };
  blocking: number;
  notImported: { type: string; count: number; reason: string }[];
  issues: Issue[];
  issuesTruncated: number;
  vouchers: { where: string; label: string; number: string; date: string; party: string; lines: number; taxable: number; sourceTax: number }[];
  vouchersTruncated: number;
}

interface Variance {
  where: string;
  type: string;
  legacyNumber: string;
  nexoraNumber: string;
  date: string;
  sourceTax: number;
  postedTax: number;
  taxDelta: number;
  sourceTotal: number | null;
  postedTotal: number;
  totalDelta: number;
}

interface CommitResult {
  firmId: number;
  firmCode: string;
  firmName: string;
  counts: Preview['summary']['counts'];
  sourceTax: number;
  projectedTax: number;
  taxDelta: number;
  variances: Variance[];
  variancesTruncated: number;
  failed: { where: string; type: string; message: string }[];
  notImported: { type: string; count: number; reason: string }[];
  adopted: { name: string; detail: string }[];
}

const rupee = (value: number) =>
  `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const deltaClass = (value: number) => (Math.abs(value) < 0.005 ? 'muted' : value > 0 ? 'danger-text' : 'ok-text');

export default function ImportPanel() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [firmName, setFirmName] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [isUtgst, setIsUtgst] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'commit' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);

  const ready = content.trim().length > 0;
  const errorIssues = useMemo(() => preview?.issues.filter((issue) => issue.severity === 'error') ?? [], [preview]);
  const warnIssues = useMemo(() => preview?.issues.filter((issue) => issue.severity === 'warning') ?? [], [preview]);

  async function readFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setPreview(null);
    setResult(null);
    setFilename(file.name);
    const text = await file.text();
    setContent(text);
    if (!firmName) setFirmName('');
  }

  async function call(path: string, confirm = false): Promise<Response> {
    return fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content,
        filename,
        firmName: firmName.trim() || undefined,
        stateCode: stateCode || undefined,
        isUtgst,
        confirm,
      }),
    });
  }

  async function runPreview() {
    setBusy('preview');
    setError(null);
    setResult(null);
    try {
      const response = await call('/api/import/preview');
      const payload = await response.json();
      if (!response.ok) {
        setError(payload.error ?? 'Preview failed');
        setPreview(null);
      } else {
        setPreview(payload as Preview);
        if (!firmName) setFirmName(payload.company?.name ?? '');
        if (!stateCode) setStateCode(payload.stateCode ?? '');
      }
    } catch {
      setError('The preview request did not reach Nexora. Is the server running?');
    } finally {
      setBusy(null);
    }
  }

  async function runCommit() {
    if (!preview) return;
    setBusy('commit');
    setError(null);
    try {
      const response = await call('/api/import/commit', true);
      const payload = await response.json();
      if (!response.ok) {
        setError(payload.error ?? 'Import failed');
      } else {
        setResult(payload as CommitResult);
      }
    } catch {
      setError('The import request did not finish. Check the firm list before retrying — a part-imported firm is listed there.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginTop: 0 }}>1 · Pick the export</h2>
        <p className="muted small">
          BUSY: Utilities → Data Management → Export (the .DAT / CSV shape). Tally: Export →
          Masters and Transactions, or the Vouchers report as XML. The format is detected from the
          file itself — you never have to know which one you have.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".dat,.csv,.txt,.xml,.XML,.tab,text/plain,application/xml"
          onChange={(event) => readFile(event.target.files?.[0])}
        />
        {filename ? (
          <p className="small">
            Loaded <b>{filename}</b> ({(content.length / 1024).toFixed(1)} KB) —{' '}
            <button className="button" type="button" onClick={() => fileRef.current?.click()}>
              choose another
            </button>
          </p>
        ) : (
          <p className="small muted">…or paste the export below.</p>
        )}
        <label>
          File contents
          <textarea
            rows={4}
            spellCheck={false}
            value={content}
            onChange={(event) => {
              setContent(event.target.value);
              setPreview(null);
              setResult(null);
            }}
            placeholder="<tallymessage>… or  [COMPANY]  Company Name|GSTIN|…"
          />
        </label>
        <div className="row-grid" style={{ marginTop: 12 }}>
          <label>
            Firm name (blank = use the file&apos;s)
            <input value={firmName} onChange={(event) => setFirmName(event.target.value)} placeholder="Sharma Electronics Pvt Ltd" />
          </label>
          <label>
            GST state (blank = use the file&apos;s)
            <select value={stateCode} onChange={(event) => setStateCode(event.target.value)}>
              <option value="">— from the file —</option>
              {INDIAN_STATES.map((state) => (
                <option key={state.code} value={state.code}>
                  {state.code} · {state.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Union Territory GST
            <select value={isUtgst ? '1' : '0'} onChange={(event) => setIsUtgst(event.target.value === '1')}>
              <option value="0">No — CGST + SGST</option>
              <option value="1">Yes — CGST + UTGST</option>
            </select>
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button type="button" className="primary" disabled={!ready || busy !== null} onClick={runPreview}>
              {busy === 'preview' ? 'Reading…' : 'Preview'}
            </button>
          </div>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      {preview ? (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>2 · What Nexora read</h2>
          <p>
            <span className="badge">{preview.source === 'busy' ? 'BUSY .DAT' : 'Tally XML'}</span>{' '}
            {preview.stats.delimiter ? <span className="badge">{`columns split on "${preview.stats.delimiter}"`}</span> : null}{' '}
            <span className="badge">{preview.stateCode || 'no state'} · {preview.isUtgst ? 'UTGST' : 'SGST'}</span>
          </p>
          <table className="grid">
            <tbody>
              <tr>
                <th>Company</th>
                <td>{preview.company.name || <span className="muted">not in the file</span>}</td>
                <th>GSTIN</th>
                <td className="small">{preview.company.gstin ?? '—'}</td>
              </tr>
              <tr>
                <th>PAN</th>
                <td className="small">{preview.company.pan ?? '—'}</td>
                <th>Books begin</th>
                <td className="small">{preview.company.booksBeginFrom ?? '—'}</td>
              </tr>
              <tr>
                <th>Masters</th>
                <td>
                  {preview.summary.counts.ledgers} ledgers · {preview.summary.counts.items} items ·{' '}
                  {preview.summary.counts.units} units
                </td>
                <th>Documents</th>
                <td>
                  {preview.summary.counts.vouchers} read · {preview.summary.counts.skippedRows} skipped
                </td>
              </tr>
            </tbody>
          </table>

          <h3>Tax the file printed vs tax Nexora will post</h3>
          <table className="grid">
            <thead>
              <tr>
                <th>Voucher type</th>
                <th className="num">Docs</th>
                <th className="num">Taxable</th>
                <th className="num">Nexora tax</th>
              </tr>
            </thead>
            <tbody>
              {preview.summary.byType.map((row) => (
                <tr key={row.type}>
                  <td>{row.label}</td>
                  <td className="num">{row.count}</td>
                  <td className="num">{rupee(row.taxable)}</td>
                  <td className="num">{rupee(row.tax)}</td>
                </tr>
              ))}
              {preview.summary.byType.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No importable vouchers were read.
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td></td>
                <td className="num">{rupee(preview.summary.sourceTax)}</td>
                <td className="num">
                  {rupee(preview.summary.projectedTax)}{' '}
                  <span className={`small ${deltaClass(preview.summary.taxDelta)}`}>
                    ({preview.summary.taxDelta >= 0 ? '+' : ''}
                    {rupee(preview.summary.taxDelta)})
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
          <p className="small muted">
            A non-zero delta is normal: BUSY rounds per line, Nexora rounds per voucher and
            re-derives the head split from the place of supply. §11.3 requires that the
            difference is shown, never hidden.
          </p>

          {preview.notImported.length ? (
            <p className="small">
              <b>Not imported:</b>{' '}
              {preview.notImported.map((row) => `${row.type} ×${row.count}`).join(', ')} — R1 posts
              sales, purchase, credit/debit note, receipt, payment, contra and journal.
            </p>
          ) : null}

          {errorIssues.length ? (
            <>
              <h3 className="danger-text">{errorIssues.length} row(s) Nexora refused</h3>
              <ul className="small">
                {errorIssues.slice(0, 40).map((issue, index) => (
                  <li key={index}>
                    <b>{issue.where}</b> — {issue.message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {warnIssues.length ? (
            <>
              <h3>{warnIssues.length} judgement call(s)</h3>
              <ul className="small muted">
                {warnIssues.slice(0, 40).map((issue, index) => (
                  <li key={index}>
                    <b>{issue.where}</b> — {issue.message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {preview.vouchers.length ? (
            <>
              <h3>First {preview.vouchers.length} documents</h3>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>No</th>
                    <th>Date</th>
                    <th>Party</th>
                    <th className="num">Lines</th>
                    <th className="num">Taxable</th>
                    <th className="num">File tax</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.vouchers.map((row) => (
                    <tr key={row.where}>
                      <td>{row.label}</td>
                      <td className="small">{row.number}</td>
                      <td className="small">{row.date}</td>
                      <td>{row.party}</td>
                      <td className="num">{row.lines}</td>
                      <td className="num">{rupee(row.taxable)}</td>
                      <td className="num">{rupee(row.sourceTax)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.vouchersTruncated ? (
                <p className="small muted">…and {preview.vouchersTruncated} more documents.</p>
              ) : null}
            </>
          ) : null}

          <div className="card" style={{ background: 'var(--panel-2, #f7f7f9)' }}>
            <b>3 · Create the firm and post</b>
            <p className="small muted">
              A new client firm is created under your CA firm with the standard 13 groups, the
              imported masters, and every document re-posted through the normal voucher engine. If
              nothing can be posted the firm is removed again — a half-imported company is worse
              than none.
            </p>
            <button type="button" className="primary" disabled={busy !== null || !preview.summary.counts.vouchers && !preview.summary.counts.ledgers} onClick={runCommit}>
              {busy === 'commit' ? 'Importing…' : `Import ${preview.summary.counts.vouchers} documents as ${firmName || preview.company.name || 'a new firm'}`}
            </button>
          </div>
        </div>
      ) : null}

      {result ? (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Imported</h2>
          <div className="ok-box">
            <b>{result.firmName}</b> — {result.counts.ledgers} ledgers, {result.counts.items} items,{' '}
            {result.counts.vouchers} vouchers posted.{' '}
            <a href={`/firm/${result.firmCode}`} className="btn primary">
              Open the books
            </a>{' '}
            <a href={`/firm/${result.firmCode}/reports`} className="btn">
              Trial balance
            </a>{' '}
            <a href={`/firm/${result.firmCode}/vouchers`} className="btn">
              Voucher register
            </a>
          </div>
          <p className="small">
            File said {rupee(result.sourceTax)} of tax · Nexora posted {rupee(result.projectedTax)}{' '}
            <span className={deltaClass(result.taxDelta)}>
              (delta {result.taxDelta >= 0 ? '+' : ''}
              {rupee(result.taxDelta)})
            </span>
          </p>

          {result.failed.length ? (
            <>
              <h3 className="danger-text">{result.failed.length} voucher(s) could not be posted</h3>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Where</th>
                    <th>Type</th>
                    <th>Why</th>
                  </tr>
                </thead>
                <tbody>
                  {result.failed.slice(0, 40).map((row, index) => (
                    <tr key={index}>
                      <td className="small">{row.where}</td>
                      <td className="small">{row.type}</td>
                      <td className="small">{row.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}

          {result.notImported.length ? (
            <p className="small muted">
              Skipped document types: {result.notImported.map((row) => `${row.type} ×${row.count}`).join(', ')}
            </p>
          ) : null}

          {result.adopted?.length ? (
            <p className="small muted">
              The firm already had these standard ledgers, so Nexora wrote the file&apos;s figures
              onto them instead of creating a duplicate:{' '}
              {result.adopted.map((row) => `${row.name} — ${row.detail}`).join('; ')}
            </p>
          ) : null}

          <h3>Variance register — legacy number → Nexora number</h3>
          <table className="grid">
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Legacy</th>
                <th>Nexora</th>
                <th className="num">File tax</th>
                <th className="num">Posted tax</th>
                <th className="num">Δ tax</th>
                <th className="num">Δ total</th>
              </tr>
            </thead>
            <tbody>
              {result.variances.map((row) => (
                <tr key={`${row.where}-${row.nexoraNumber}`}>
                  <td className="small">{row.date}</td>
                  <td className="small">{row.type}</td>
                  <td className="small">{row.legacyNumber}</td>
                  <td>
                    <b>{row.nexoraNumber}</b>
                  </td>
                  <td className="num">{rupee(row.sourceTax)}</td>
                  <td className="num">{rupee(row.postedTax)}</td>
                  <td className={`num ${deltaClass(row.taxDelta)}`}>
                    {row.taxDelta >= 0 ? '+' : ''}
                    {rupee(row.taxDelta)}
                  </td>
                  <td className={`num ${deltaClass(row.totalDelta)}`}>
                    {row.totalDelta >= 0 ? '+' : ''}
                    {rupee(row.totalDelta)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.variancesTruncated ? (
            <p className="small muted">…and {result.variancesTruncated} more rows.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
