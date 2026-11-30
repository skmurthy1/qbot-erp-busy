// The /ca screens each render their own topbar, so there is no shared chrome left
// for this layout to own — what it does carry is the keyboard shell. Every CA-side
// screen needs the same Go To / Switch To / legend, and a per-page mount would mean
// a dispatcher per page, which is exactly the second source of truth §13 warns about.
import { getSession } from '@/lib/server/session';
import KeyShell from '@/components/KeyShell';

export default async function CaLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // A signed-out visitor gets no keys: the pages under /ca redirect them to /login,
  // and a shortcut bar on a login screen would be a keyboard into nowhere.
  if (!session) return <>{children}</>;
  return (
    <>
      {children}
      <KeyShell role={session.role} />
    </>
  );
}
