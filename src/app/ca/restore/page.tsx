// CA console — restore a company backup bundle into a NEW client firm
// (blueprint ch42: restore-into-new-company is the safe default; overwrite
// modes land in R2 with maker-checker).
import Link from 'next/link';
import { requireCaUser } from '@/lib/server/session';
import { restoreBackupAction } from '../actions';
import CaNav from '@/components/CaNav';

export default async function RestorePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  await requireCaUser();
  const { error, ok } = await searchParams;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Restore backup</h1>
          <p className="muted">
            The bundle becomes a new client firm under your CA firm — the original is never touched.
          </p>
        </div>
        <Link className="btn" href="/ca">
          ← CA console
        </Link>
      </div>

      {error ? <div className="error-box">{error}</div> : null}
      {ok ? <div className="ok-box">{ok}</div> : null}

      <CaNav active="/ca/restore" />

      <div className="card" style={{ maxWidth: 640 }}>
        <form action={restoreBackupAction} className="stack">
          <label>
            Backup bundle (.json)
            <input type="file" name="file" accept="application/json,.json" required />
          </label>
          <p className="small muted">
            The bundle carries a sha256 checksum — a corrupt or edited file is rejected before anything is
            written. The restored postings must balance or the restore aborts entirely.
          </p>
          <button type="submit" className="primary">
            Restore into new firm
          </button>
        </form>
      </div>
    </main>
  );
}
