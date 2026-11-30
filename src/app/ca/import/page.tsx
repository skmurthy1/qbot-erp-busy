// CA console — import legacy books (blueprint ch10–ch12, F-11). The page itself writes
// nothing: it renders the interactive panel, which previews through /api/import/preview and
// only creates a firm through /api/import/commit after the CA has seen the variance.
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { requireCaUser } from '@/lib/server/session';
import ImportPanel from './ImportPanel';
import CaNav from '@/components/CaNav';

export default async function ImportPage() {
  await requireCaUser();

  return (
    <>
      <header className="topbar">
        <Brand name="Nexora Books" />
        <span className="badge">Migration</span>
        <span className="spacer" />
        <Link className="btn" href="/ca">
          ← CA console
        </Link>
      </header>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>Import from BUSY or Tally</h1>
            <p className="muted">
              A legacy export becomes a new client firm: masters first, then every voucher
              re-posted through the same GST engine the screens use, so the opening balances,
              the head split and the audit trail are Nexora&apos;s own — not a copy of the old
              software&apos;s arithmetic.
            </p>
          </div>
        </div>
        <CaNav active="/ca/import" />
        <ImportPanel />
      </main>
    </>
  );
}
