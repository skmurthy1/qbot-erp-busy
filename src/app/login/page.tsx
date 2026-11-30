import Link from 'next/link';
import { loginAction } from '../actions';
import logo from '@/assets/logo.png';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
      <div className="card" style={{ minWidth: 340, padding: 24 }}>
        <img src={logo.src} alt="Nexora Books" width={56} height={56} className="login-logo" />
        <h1 style={{ marginBottom: 2 }}>Nexora Books</h1>
        <p className="muted small" style={{ marginBottom: 16 }}>
          GST accounting for CA firms and their client firms
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        <form action={loginAction} className="stack">
          <label>
            Email
            <input name="email" type="email" required autoFocus placeholder="ca.admin@nexora.test" />
          </label>
          <label>
            Password
            <input name="password" type="password" required />
          </label>
          <button type="submit" className="primary">
            Sign in
          </button>
        </form>
        <p className="muted small" style={{ marginTop: 14 }}>
          Logins are issued by your CA firm. Ask them if you cannot sign in.
        </p>
        <p className="muted small">
          <Link href="/">← Back to overview</Link>
        </p>
      </div>
    </main>
  );
}
