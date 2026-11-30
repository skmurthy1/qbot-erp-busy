import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireCaUser } from '@/lib/server/session';
import { acknowledgeIssuedAction } from '../actions';

const ISSUED_COOKIE = 'nexora_issued';

interface IssuedCredential {
  label: string;
  email: string;
  role: string;
  password: string;
  delivery?: string;
}

export default async function IssuedPage() {
  await requireCaUser();
  const store = await cookies();
  const raw = store.get(ISSUED_COOKIE)?.value;
  if (!raw) redirect('/ca');

  let issued: IssuedCredential[] = [];
  try {
    issued = JSON.parse(raw) as IssuedCredential[];
  } catch {
    redirect('/ca');
  }

  return (
    <main className="page">
      <h1>Credentials issued</h1>
      <div className="credentials">
        <p>
          <strong>Shown once, never stored in plain text.</strong> A copy is emailed when the mailer
          is configured; otherwise hand these over out-of-band (phone/SMS/WhatsApp). The user must
          change the password after first login.
        </p>
        <table>
          <tbody>
            {issued.map((row, index) => (
              <tr key={index}>
                <td className="muted">{row.label}</td>
                <td>{row.email}</td>
                <td>
                  <span className="badge">{row.role}</span>
                </td>
                <td className="pw">{row.password}</td>
                <td className="small muted">{row.delivery ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ marginTop: 14 }}>
        <form action={acknowledgeIssuedAction}>
          <button type="submit" className="primary">
            I have saved these — back to console
          </button>
        </form>
      </p>
    </main>
  );
}
