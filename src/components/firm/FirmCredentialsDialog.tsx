import { Copy, KeyRound, Plus, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import type { CaFirm, ClientUser, ISODate } from '@/types/admin';
import {
  clientUsers,
  credentialSheet,
  isValidCredentialPassword,
  isValidLoginId,
  loginIdTaken,
  makeClientUser,
  normalizeLoginId,
  suggestClientLoginId,
} from '@/lib/cafirm';
import { credentialProblems } from '@/lib/credentials';
import { formatDate } from '@/lib/date';
import { uid } from '@/lib/id';
import { copyToClipboard, newCredentialPassword } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

interface FirmCredentialsDialogProps {
  firm: CaFirm;
  clientId: string | null;
  today: ISODate;
  onClose: () => void;
}

export function FirmCredentialsDialog({
  firm,
  clientId,
  today,
  onClose,
}: FirmCredentialsDialogProps) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const client = clientId ? state.clients.find((candidate) => candidate.id === clientId) : undefined;
  const users = client ? clientUsers(client) : [];

  // J-3 — the panel below is the only place an issued password exists as text. Rotating one used to
  // add the user ID to a `revealed` set, which kept every client password readable for as long as the
  // dialog stayed open.
  const [issued, setIssued] = useState<{ loginId: string; secret: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [loginTouched, setLoginTouched] = useState(false);
  const [error, setError] = useState('');
  const [removingId, setRemovingId] = useState<string | null>(null);

  useEffect(() => {
    setIssued(null);
    setAdding(false);
    setName('');
    setLoginId('');
    setPassword('');
    setLoginTouched(false);
    setError('');
    setRemovingId(null);
  }, [clientId]);

  const startAdd = () => {
    if (!client) return;
    setName(client.ownerName);
    setLoginId(suggestClientLoginId(client.businessName, state.caFirms, state.clients));
    setPassword(newCredentialPassword());
    setLoginTouched(false);
    setError('');
    setAdding(true);
  };

  const saveUser = () => {
    if (!client) return;
    setError('');
    const normalized = normalizeLoginId(loginId);
    if (!isValidLoginId(normalized)) {
      setError('User ID needs 3–24 letters, digits, dots, dashes or underscores.');
      return;
    }
    if (loginIdTaken(state.caFirms, state.clients, normalized, { clientId: client.id })) {
      setError('That user ID is already taken. Choose another.');
      return;
    }
    if (!isValidCredentialPassword(password)) {
      const problems = credentialProblems(password, normalized);
      setError(problems.length > 0 ? `Password: ${problems.join(' ')}` : 'Password does not meet the policy.');
      return;
    }
    const user: ClientUser = makeClientUser(
      { name: name.trim() || client.ownerName, loginId: normalized, password },
      today,
      uid('usr'),
    );
    dispatch({ type: 'client/userAdd', clientId: client.id, user, actor: firm.name });
    setIssued({ loginId: user.loginId, secret: password });
    setAdding(false);
    toast(`User ${user.loginId} created for ${client.businessName}`, 'success');
  };

  const resetPassword = (user: ClientUser) => {
    if (!client) return;
    const next = newCredentialPassword();
    dispatch({
      type: 'client/userReset',
      clientId: client.id,
      userId: user.id,
      password: next,
      mustChangePassword: true,
      actor: firm.name,
    });
    setIssued({ loginId: user.loginId, secret: next });
    toast(`Password rotated for ${user.loginId} · shown once`, 'success');
  };

  const removeUser = (user: ClientUser) => {
    if (!client) return;
    dispatch({
      type: 'client/userRemove',
      clientId: client.id,
      userId: user.id,
      actor: firm.name,
    });
    setRemovingId(null);
    toast(`${user.loginId} removed`);
  };

  const copyAll = async () => {
    if (!client) return;
    const ok = await copyToClipboard(credentialSheet(firm, client, users));
    toast(ok ? 'Login IDs copied — passwords are issued separately' : 'Copy failed', ok ? 'success' : 'error');
  };

  return (
    <Dialog
      open={Boolean(client)}
      onClose={onClose}
      title={client ? `Logins · ${client.businessName}` : 'Client logins'}
      description="Share these credentials with your client. You can rotate or revoke them at any time."
      size="md"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button size="sm" onClick={copyAll} disabled={!client}>
            <Copy className="size-3.5" />
            Copy all
          </Button>
        </>
      }
    >
      {client ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Portal ID {client.credentials.portalId} · {users.length} user
              {users.length === 1 ? '' : 's'}
            </p>
            {!adding ? (
              <Button variant="secondary" size="sm" onClick={startAdd}>
                <UserPlus className="size-3.5" />
                Add user
              </Button>
            ) : null}
          </div>

          {issued ? (
            <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-amber">
                    Shown once · {issued.loginId}
                  </p>
                  <p className="mt-1.5 font-mono text-sm text-primary">{issued.secret}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyToClipboard(
                        `Sign in: #/erp/login\nUser ID: ${issued.loginId}\nPassword: ${issued.secret}`,
                      );
                      toast(ok ? 'Login sheet copied' : 'Copy failed', ok ? 'success' : 'error');
                    }}
                    aria-label="Copy login sheet"
                    title="Copy login sheet"
                    className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Copy className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIssued(null)}
                    aria-label="Dismiss issued password"
                    title="Done showing it"
                    className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <ShieldCheck className="size-3.5" />
                  </button>
                </div>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                Send this to the client now. Only its digest is stored, the client must set a new
                password at first sign-in, and closing this panel ends the only view it ever gets.
              </p>
            </div>
          ) : null}

          {users.length === 0 && !adding ? (
            <p className="rounded-sm border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              No user IDs yet. Add one so the client can sign in.
            </p>
          ) : null}

          <ul className="divide-y divide-border rounded-sm border border-border">
            {users.map((user) => (
              <li key={user.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{user.name || 'Client user'}</p>
                  <p className="mt-0.5 font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
                    {user.loginId}
                  </p>
                </div>
                <p
                  className={
                    user.mustChangePassword
                      ? 'text-[11px] text-brand-amber'
                      : 'text-[11px] text-muted-foreground'
                  }
                >
                  {user.mustChangePassword
                    ? 'Issued · must be changed'
                    : user.passwordSetAt
                      ? `Set ${formatDate(user.passwordSetAt.slice(0, 10))}`
                      : 'Set by the user'}
                </p>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyToClipboard(`User ID ${user.loginId}`);
                      toast(ok ? 'User ID copied' : 'Copy failed', ok ? 'success' : 'error');
                    }}
                    aria-label={`Copy user ID for ${user.loginId}`}
                    title="Copy user ID"
                    className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Copy className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => resetPassword(user)}
                    aria-label={`Reset password for ${user.loginId}`}
                    title="Reset password"
                    className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <KeyRound className="size-3.5" />
                  </button>
                  {removingId === user.id ? (
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => removeUser(user)}
                        className="rounded-sm bg-brand-red px-2 py-1 text-[11px] font-medium text-white"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemovingId(null)}
                        className="rounded-sm border border-border px-2 py-1 text-[11px]"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRemovingId(user.id)}
                      aria-label={`Revoke ${user.loginId}`}
                      title="Revoke access"
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {adding ? (
            <div className="space-y-3 rounded-sm border border-border bg-muted/30 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="User name" htmlFor="firm-user-name">
                  <Input
                    id="firm-user-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Accounts contact"
                  />
                </Field>
                <Field label="User ID" htmlFor="firm-user-login">
                  <Input
                    id="firm-user-login"
                    value={loginId}
                    onChange={(event) => {
                      setLoginTouched(true);
                      setLoginId(event.target.value.toUpperCase());
                    }}
                    placeholder="e.g. KIRAN-TX"
                    className="font-mono uppercase tracking-[0.06em]"
                  />
                </Field>
                <Field label="Password" htmlFor="firm-user-password">
                  <Input
                    id="firm-user-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="font-mono"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() =>
                      setPassword(newCredentialPassword())
                    }
                  >
                    Generate password
                  </Button>
                </div>
              </div>
              {!loginTouched ? (
                <p className="text-[11px] text-muted-foreground">
                  Suggested ID follows the client firm name. Edit it if you prefer a
                  different pattern.
                </p>
              ) : null}
              {error ? <p className="text-xs text-brand-red">{error}</p> : null}
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setAdding(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={saveUser}>
                  <Plus className="size-3.5" />
                  Create user
                </Button>
              </div>
            </div>
          ) : null}

          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            Clients sign in at #/erp/login with User ID and password.
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
