import { requireFirmAccess } from '@/lib/server/session';
import { Brand } from '@/components/Brand';
import { logoutAction } from '@/app/actions';
import FirmNav from './nav';
import KeyShell from '@/components/KeyShell';

export default async function FirmLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const access = await requireFirmAccess(code);

  return (
    <>
      <header className="topbar">
        <Brand name={access.firm.name} />
        <span className="badge">{access.firm.gstin ?? 'No GSTIN'}</span>
        <FirmNav code={code} />
        <span className="spacer" />
        <span className="muted small">
          {access.user.name} · {access.user.role}
        </span>
        <form action={logoutAction}>
          <button type="submit">Sign out</button>
        </form>
      </header>
      {access.impersonating ? (
        <div className="impersonation">
          CA access: {access.user.name} ({access.user.role}) is working inside{' '}
          {access.firm.name}. Every action is attributed to both of you in the audit trail, and the
          client owner can see this activity in “CA activity on your books”.
        </div>
      ) : null}
      <main className="page">{children}</main>
      {/* One dispatcher for the whole company workspace: the registry decides which
          keys exist for this role, so a viewer never sees a voucher shortcut listed. */}
      <KeyShell role={access.user.role} />
    </>
  );
}
