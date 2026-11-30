import Link from 'next/link';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { clientFirms } from '@/db/schema';
import { getSession } from '@/lib/server/session';
import { Brand } from '@/components/Brand';
import logo from '@/assets/logo.png';

// The public front door. Anyone with a login still lands on their desk; anyone
// without one reads what the product is instead of being bounced to /login.
export default async function Home() {
  const session = await getSession();
  if (session) {
    if (session.role === 'ca_admin' || session.role === 'ca_staff') redirect('/ca');
    if (session.defaultClientFirmId) {
      const [firm] = await db
        .select({ code: clientFirms.code })
        .from(clientFirms)
        .where(eq(clientFirms.id, session.defaultClientFirmId));
      if (firm) redirect(`/firm/${firm.code}`);
    }
    redirect('/login');
  }

  return (
    <>
      <header className="topbar landing-bar">
        <Link href="/" className="brand-link">
          <Brand name="Nexora Books" />
        </Link>
        <span className="spacer" />
        <Link href="/login" className="button primary">
          Sign in
        </Link>
      </header>

      <main className="landing">
        <section className="landing-hero">
          <div>
            <p className="landing-kicker">GST accounting · built for the practice</p>
            <h1 className="landing-title">
              Every client&apos;s books, vouchers and GST returns in one workspace.
            </h1>
            <p className="landing-lede">
              Nexora Books keeps the accounting for a CA firm and all of its client firms: GST
              invoices with HSN and place of supply, a day book you enter from the keyboard, trial
              balance that must balance, and return figures prepared for you to file on the portal.
            </p>
            <p className="landing-actions">
              <Link href="/login" className="button primary landing-cta">
                Sign in
              </Link>
              <span className="muted small">Logins are issued by your CA firm.</span>
            </p>
          </div>

          <div className="card landing-sample" aria-label="Sample trial balance">
            <div className="landing-sample-head">
              <span className="small muted">Trial balance · sample</span>
              <span className="badge ok">balanced</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Ledger</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Sales — 18%</td><td className="num">—</td><td className="num">8,40,000.00</td></tr>
                <tr><td>Output CGST</td><td className="num">—</td><td className="num">75,600.00</td></tr>
                <tr><td>Output SGST</td><td className="num">—</td><td className="num">75,600.00</td></tr>
                <tr><td>Purchases</td><td className="num">5,20,000.00</td><td className="num">—</td></tr>
                <tr><td>Input IGST</td><td className="num">46,800.00</td><td className="num">—</td></tr>
                <tr><td>HDFC Bank</td><td className="num">6,24,400.00</td><td className="num">—</td></tr>
                <tr><td>Capital A/c</td><td className="num">—</td><td className="num">2,00,000.00</td></tr>
                <tr><td>Round Off</td><td className="num">—</td><td className="num">0.00</td></tr>
              </tbody>
              <tfoot>
                <tr><td>Total</td><td className="num">11,91,200.00</td><td className="num">11,91,200.00</td></tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className="landing-features">
          <article className="card">
            <h2>Vouchers, the Tally way</h2>
            <p className="muted">
              Sales, purchase, receipt, payment, contra and journal on the keys you already use.
              GST lines carry HSN, rate, cess, place of supply and intra/inter-state split.
            </p>
          </article>
          <article className="card">
            <h2>Books that always balance</h2>
            <p className="muted">
              Day book, trial balance, receivables and payables, bank reconciliation and post-dated
              cheques — every figure traceable to a posted voucher, with an audit trail behind it.
            </p>
          </article>
          <article className="card">
            <h2>Returns prepared, not filed</h2>
            <p className="muted">
              GSTR-1 and 3B tables, HSN summary and the Rule 88A set-off worked out for the period.
              Export or snapshot the figures with a book hash; the CA files on the GST portal.
            </p>
          </article>
          <article className="card">
            <h2>One login, many clients</h2>
            <p className="muted">
              A practice console for up to 1,000 client firms: pinned companies, issued logins,
              import from BUSY or Tally, backup and restore — each firm&apos;s books kept separate.
            </p>
          </article>
        </section>

        <section className="landing-close card">
          <div>
            <h2>Have a login?</h2>
            <p className="muted">
              Your CA firm issues the email and one-time password. Change it after the first sign-in.
            </p>
          </div>
          <Link href="/login" className="button primary">
            Sign in
          </Link>
        </section>
      </main>

      <footer className="landing-foot">
        <img src={logo.src} alt="" width={18} height={18} className="brand-mark" />
        <span>Nexora Books</span>
        <span className="muted small">· GST accounting for CA firms · nexorasoftwares.online</span>
      </footer>
    </>
  );
}