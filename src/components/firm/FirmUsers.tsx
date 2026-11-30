import { Copy, KeyRound, Search, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { CaFirm, ClientUser, ISODate, TenantClient } from '@/types/admin';
import { clientUsers, firmClients } from '@/lib/cafirm';
import { formatDate } from '@/lib/date';
import { copyToClipboard, newCredentialPassword } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { FirmCredentialsDialog } from './FirmCredentialsDialog';

/** J-3 — the row can no longer show a password, only what state the password is in. */
function userStatus(user: ClientUser): string {
  if (user.mustChangePassword) return 'Issued · must be changed';
  if (user.passwordSetAt) return `Set ${formatDate(user.passwordSetAt.slice(0, 10))}`;
  return 'Set by the user';
}

export function FirmUsers({ firm, today }: { firm: CaFirm; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [query, setQuery] = useState('');
  // J-3 — a rotated password is printed in this dialog and nowhere else. It used to be revealed in
  // the row and pasted into a toast, which meant a live practice could read every client's password
  // off the screen months after issuing it.
  const [issued, setIssued] = useState<{ loginId: string; secret: string } | null>(null);
  const [credentialClientId, setCredentialClientId] = useState<string | null>(null);

  const clients = useMemo(() => firmClients(state.clients, firm.id), [state.clients, firm.id]);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return clients.flatMap((client) =>
      clientUsers(client)
        .filter((user) => {
          if (!needle) return true;
          return (
            user.name.toLowerCase().includes(needle) ||
            user.loginId.toLowerCase().includes(needle) ||
            client.businessName.toLowerCase().includes(needle)
          );
        })
        .map((user) => ({ client, user })),
    );
  }, [clients, query]);

  const clientsWithoutLogin = clients.filter((client) => clientUsers(client).length === 0);

  const resetPassword = (client: TenantClient, userId: string, loginId: string) => {
    const next = newCredentialPassword();
    dispatch({
      type: 'client/userReset',
      clientId: client.id,
      userId,
      password: next,
      mustChangePassword: true,
      actor: firm.name,
    });
    setIssued({ loginId, secret: next });
    toast(`Password rotated for ${loginId} · shown once`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl leading-tight">Users &amp; access</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Every client login your practice issued. Rotating a password shows the new one
            once; after that only its digest is kept, so nobody can read a client&apos;s
            password off this screen.
          </p>
        </div>
        <a
          href="#/firm/clients"
          className="inline-flex h-9 items-center gap-1.5 rounded-sm border border-border bg-card px-3 text-xs transition-colors hover:bg-muted"
        >
          <KeyRound className="size-3.5" />
          Manage per client
        </a>
      </div>

      {clientsWithoutLogin.length > 0 ? (
        <div className="rounded-sm border border-brand-amber/40 bg-highlight px-3 py-2 text-xs">
          {clientsWithoutLogin.length} client firm
          {clientsWithoutLogin.length === 1 ? ' has' : 's have'} no login yet. Add one from{' '}
          <a href="#/firm/clients" className="text-primary hover:underline">
            Client firms
          </a>
          .
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search users, IDs or client firms"
            className="pl-9"
            aria-label="Search users"
          />
        </div>
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {rows.length} user{rows.length === 1 ? '' : 's'}
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-6 py-10 text-center">
          <p className="text-sm font-medium">No client logins yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Create a client firm and set the user ID and password your client will use.
          </p>
        </div>
      ) : (
        <Table minWidth={780}>
          <THead>
            <Tr>
              <Th>Client firm</Th>
              <Th>User</Th>
              <Th>User ID</Th>
              <Th>Password status</Th>
              <Th align="right">Actions</Th>
            </Tr>
          </THead>
          <tbody>
            {rows.map(({ client, user }) => (
              <Tr key={`${client.id}:${user.id}`}>
                <Td>
                  <p className="font-medium">{client.businessName}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {client.credentials.portalId}
                  </p>
                </Td>
                <Td>{user.name || 'Client user'}</Td>
                <Td mono>{user.loginId}</Td>
                <Td>
                  <span
                    className={
                      user.mustChangePassword
                        ? 'text-[11px] text-brand-amber'
                        : 'text-[11px] text-muted-foreground'
                    }
                  >
                    {userStatus(user)}
                  </span>
                </Td>
                <Td align="right">
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyToClipboard(
                          `${client.businessName} · sign in #/erp/login · User ID ${user.loginId}`,
                        );
                        toast(
                          ok ? 'User ID copied · password is issued separately' : 'Copy failed',
                          ok ? 'success' : 'error',
                        );
                      }}
                      title="Copy user ID"
                      aria-label={`Copy user ID for ${user.loginId}`}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Copy className="size-3.5" />
                    </button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => resetPassword(client, user.id, user.loginId)}
                    >
                      Reset
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setCredentialClientId(client.id)}
                    >
                      Manage
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}

      <Dialog
        open={Boolean(issued)}
        onClose={() => setIssued(null)}
        title="New password issued"
        description={issued ? `User ID ${issued.loginId}` : undefined}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setIssued(null)}>
              Close
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                if (!issued) return;
                const ok = await copyToClipboard(
                  `Sign in: #/erp/login\nUser ID: ${issued.loginId}\nPassword: ${issued.secret}`,
                );
                toast(ok ? 'Login sheet copied' : 'Copy failed', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy login sheet
            </Button>
          </>
        }
      >
        {issued ? (
          <div className="space-y-3">
            <div className="rounded-sm border border-border bg-muted/40 px-3 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {issued.loginId}
              </p>
              <p className="mt-2 text-sm">
                Password · <span className="font-mono text-primary">{issued.secret}</span>
              </p>
            </div>
            <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              Send it to the client now. The account forces a new password at the next sign-in,
              and this dialog cannot be opened again for the same one.
            </p>
          </div>
        ) : null}
      </Dialog>

      <FirmCredentialsDialog
        firm={firm}
        clientId={credentialClientId}
        today={today}
        onClose={() => setCredentialClientId(null)}
      />
    </div>
  );
}
