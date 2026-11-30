import { Building2, Copy, KeyRound, LogIn, Plus, Power } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import type { CaFirm, ISODate } from '@/types/admin';
import {
  firmClients,
  isValidCredentialPassword,
  isValidLoginId,
  loginIdTaken,
  makeCaFirm,
  MAX_FIRM_CLIENTS,
  normalizeLoginId,
} from '@/lib/cafirm';
import { credentialProblems } from '@/lib/credentials';
import { formatDate } from '@/lib/date';
import { uid } from '@/lib/id';
import { navigate } from '@/lib/route';
import { isValidEmail, isValidMobile } from '@/lib/validation';
import { copyToClipboard, newCredentialPassword } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

const EMPTY_DRAFT = {
  name: '',
  ownerName: '',
  mobile: '',
  email: '',
  loginId: '',
  password: '',
};

/**
 * J-3 — what the console hands over when it issues or rotates a super login. The secret lives here,
 * in the component that is about to close, and never in the store: the row in the table below can no
 * longer show a password because there is no password left to show, only the record that one exists.
 */
interface IssueSheet {
  title: string;
  firmId: string;
  name: string;
  loginId: string;
  secret: string;
  maxClients: number;
}

/** How a stored firm credential reads once the plaintext is gone from the row. */
function credentialStatus(firm: CaFirm): string {
  if (firm.mustChangePassword) return 'Issued · must be changed at first sign-in';
  if (firm.passwordSetAt) return `Set ${formatDate(firm.passwordSetAt.slice(0, 10))}`;
  return 'Password set by the practice';
}

export function CaFirmsTab({ today }: { today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState({ ...EMPTY_DRAFT });
  const [formError, setFormError] = useState('');
  const [issue, setIssue] = useState<IssueSheet | null>(null);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return state.caFirms.filter((firm) => {
      if (!needle) return true;
      return (
        firm.name.toLowerCase().includes(needle) ||
        firm.loginId.toLowerCase().includes(needle) ||
        firm.ownerName.toLowerCase().includes(needle) ||
        firm.mobile.includes(needle)
      );
    });
  }, [state.caFirms, query]);

  const totalFirmClients = state.caFirms.reduce(
    (sum, firm) => sum + firmClients(state.clients, firm.id).length,
    0,
  );
  const activeFirms = state.caFirms.filter((firm) => firm.active).length;

  const openConsole = (firm: CaFirm) => {
    dispatch({ type: 'cafirm/login', caFirmId: firm.id, now: Date.now() });
    toast(`Opened ${firm.name} console`, 'success');
    navigate({ area: 'firm', firmTab: 'overview' });
  };

  const resetPassword = (firm: CaFirm) => {
    const next = newCredentialPassword();
    dispatch({
      type: 'cafirm/resetPassword',
      id: firm.id,
      password: next,
      mustChangePassword: true,
    });
    setIssue({
      title: 'CA firm password reset',
      firmId: firm.id,
      name: firm.name,
      loginId: firm.loginId,
      secret: next,
      maxClients: firm.maxClients || MAX_FIRM_CLIENTS,
    });
    toast(`New password issued for ${firm.loginId} · shown once`, 'success');
  };

  const openCreate = () => {
    setDraft({ ...EMPTY_DRAFT, password: newCredentialPassword() });
    setFormError('');
    setCreateOpen(true);
  };

  const submit = () => {
    setFormError('');
    const name = draft.name.trim();
    const ownerName = draft.ownerName.trim();
    const mobile = draft.mobile.replace(/\D/g, '').slice(-10);
    const email = draft.email.trim();
    const loginId = normalizeLoginId(draft.loginId);

    if (!name) {
      setFormError('CA firm name is required.');
      return;
    }
    if (!ownerName) {
      setFormError('Partner name is required.');
      return;
    }
    if (!isValidMobile(mobile)) {
      setFormError('Enter a valid 10-digit mobile number.');
      return;
    }
    if (email && !isValidEmail(email)) {
      setFormError('The email address does not look valid.');
      return;
    }
    if (!isValidLoginId(loginId)) {
      setFormError('Login ID needs 3–24 letters, digits, dots, dashes or underscores.');
      return;
    }
    if (loginIdTaken(state.caFirms, state.clients, loginId)) {
      setFormError('That login ID is already in use. Choose another.');
      return;
    }
    if (!isValidCredentialPassword(draft.password)) {
      const problems = credentialProblems(draft.password, loginId);
      setFormError(
        problems.length > 0 ? `Password: ${problems.join(' ')}` : 'Password does not meet the policy.',
      );
      return;
    }

    const firm = makeCaFirm(
      { name, ownerName, mobile, email, loginId, password: draft.password },
      today,
      uid('cf'),
    );
    dispatch({ type: 'cafirm/create', firm });
    setCreateOpen(false);
    setIssue({
      title: 'CA firm created',
      firmId: firm.id,
      name: firm.name,
      loginId: firm.loginId,
      secret: draft.password,
      maxClients: firm.maxClients || MAX_FIRM_CLIENTS,
    });
    toast(`${firm.name} created · share ${firm.loginId}`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl leading-tight">CA firms</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Issue a super login to a practice. The firm then creates client books (up to{' '}
            {MAX_FIRM_CLIENTS.toLocaleString('en-IN')} per firm) and manages their user IDs.
          </p>
        </div>
        <Button size="sm" onClick={openCreate}>
          <Plus className="size-3.5" />
          New CA firm
        </Button>
      </div>

      <div className="grid grid-cols-3 divide-x divide-border border border-border bg-card">
        <div className="px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            CA firms
          </p>
          <p className="mt-1 font-mono text-lg tabular-nums">{state.caFirms.length}</p>
        </div>
        <div className="px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Active firms
          </p>
          <p className="mt-1 font-mono text-lg tabular-nums">{activeFirms}</p>
        </div>
        <div className="px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Client firms managed
          </p>
          <p className="mt-1 font-mono text-lg tabular-nums">{totalFirmClients}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search CA firms, logins or partners"
          aria-label="Search CA firms"
          className="max-w-xs"
        />
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {rows.length} of {state.caFirms.length}
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-6 py-10 text-center">
          <Building2 className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">No CA firms yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Issue the first super login to a chartered accountant practice.
          </p>
          <Button size="sm" className="mt-4" onClick={openCreate}>
            <Plus className="size-3.5" />
            New CA firm
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-sm border border-border bg-card">
          <table className="w-full min-w-[860px] border-collapse text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                {['CA firm', 'Partner', 'Client firms', 'Login', 'Status', ''].map((label) => (
                  <th
                    key={label || 'actions'}
                    className="whitespace-nowrap border-b border-border px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((firm) => {
                const count = firmClients(state.clients, firm.id).length;
                return (
                  <tr key={firm.id} className="border-b border-border/70 last:border-b-0">
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{firm.name}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Created {formatDate(firm.createdAt)} · cap{' '}
                        {firm.maxClients.toLocaleString('en-IN')}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p>{firm.ownerName}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {firm.mobile}
                        {firm.email ? ` · ${firm.email}` : ''}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-mono text-xs tabular-nums">
                        {count} / {firm.maxClients.toLocaleString('en-IN')}
                      </p>
                      <div className="mt-1 h-1 w-20 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.min(100, (count / firm.maxClients) * 100)}%` }}
                        />
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-mono text-[11px] uppercase tracking-[0.06em]">
                        {firm.loginId}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                        {credentialStatus(firm)}
                        <button
                          type="button"
                          onClick={async () => {
                            // Only the login ID is copied. There is nothing secret left in the row
                            // to copy, and a password that travels in a clipboard is the one that
                            // ends up in a group chat.
                            const ok = await copyToClipboard(
                              `${firm.name} · CA firm console #/firm/login · Login ID ${firm.loginId}`,
                            );
                            toast(ok ? 'Firm login ID copied' : 'Copy failed', ok ? 'success' : 'error');
                          }}
                          aria-label="Copy firm login ID"
                          className="transition-colors hover:text-foreground"
                        >
                          <Copy className="size-3" />
                        </button>
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={
                          firm.active
                            ? 'font-mono text-[10px] uppercase tracking-[0.12em] text-primary'
                            : 'font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground'
                        }
                      >
                        {firm.active ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => resetPassword(firm)}
                          title="Reset firm password"
                          aria-label={`Reset password for ${firm.name}`}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <KeyRound className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            dispatch({
                              type: 'cafirm/update',
                              id: firm.id,
                              patch: { active: !firm.active },
                            });
                            toast(
                              `${firm.name} ${firm.active ? 'paused' : 'reactivated'}`,
                              firm.active ? 'default' : 'success',
                            );
                          }}
                          title={firm.active ? 'Pause firm' : 'Reactivate firm'}
                          aria-label={firm.active ? 'Pause CA firm' : 'Reactivate CA firm'}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Power className="size-3.5" />
                        </button>
                        <Button size="sm" variant="secondary" onClick={() => openConsole(firm)}>
                          <LogIn className="size-3.5" />
                          Open
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New CA firm"
        description="This becomes the practice's super login. They manage their own client firms."
        size="md"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={submit}>
              <Plus className="size-3.5" />
              Create CA firm
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Firm name" htmlFor="ca-name" className="sm:col-span-2">
            <Input
              id="ca-name"
              data-autofocus
              value={draft.name}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, name: event.target.value }))
              }
              placeholder="e.g. Vidya & Associates"
            />
          </Field>
          <Field label="Partner / owner" htmlFor="ca-owner">
            <Input
              id="ca-owner"
              value={draft.ownerName}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, ownerName: event.target.value }))
              }
              placeholder="CA name"
            />
          </Field>
          <Field label="Mobile" htmlFor="ca-mobile">
            <Input
              id="ca-mobile"
              inputMode="numeric"
              value={draft.mobile}
              onChange={(event) =>
                setDraft((previous) => ({
                  ...previous,
                  mobile: event.target.value.replace(/\D/g, '').slice(0, 10),
                }))
              }
              placeholder="98765 43210"
              className="font-mono tabular-nums"
            />
          </Field>
          <Field label="Email (optional)" htmlFor="ca-email">
            <Input
              id="ca-email"
              type="email"
              value={draft.email}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, email: event.target.value }))
              }
              placeholder="partner@capractice.in"
            />
          </Field>
          <Field label="Login ID" htmlFor="ca-login">
            <Input
              id="ca-login"
              value={draft.loginId}
              onChange={(event) =>
                setDraft((previous) => ({
                  ...previous,
                  loginId: event.target.value.toUpperCase(),
                }))
              }
              placeholder="VIDYA-CA"
              className="font-mono uppercase tracking-[0.06em]"
            />
          </Field>
          <Field label="Password" htmlFor="ca-password" className="sm:col-span-2">
            <div className="flex gap-2">
              <Input
                id="ca-password"
                value={draft.password}
                onChange={(event) =>
                  setDraft((previous) => ({ ...previous, password: event.target.value }))
                }
                className="font-mono"
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setDraft((previous) => ({ ...previous, password: newCredentialPassword() }))
                }
              >
                Generate
              </Button>
            </div>
          </Field>
          {formError ? (
            <p role="alert" className="sm:col-span-2 text-xs text-brand-red">
              {formError}
            </p>
          ) : (
            <p className="sm:col-span-2 text-[11px] leading-relaxed text-muted-foreground">
              The firm can create up to {MAX_FIRM_CLIENTS.toLocaleString('en-IN')} client
              firms. Share the login ID and password with the practice once created.
            </p>
          )}
        </div>
      </Dialog>

      <Dialog
        open={Boolean(issue)}
        onClose={() => setIssue(null)}
        title={issue?.title ?? 'CA firm created'}
        description="Shown once. Copy it or write it down now — the console cannot read it back."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setIssue(null)}>
              Done
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (!issue) return;
                const firm = state.caFirms.find((candidate) => candidate.id === issue.firmId);
                if (firm) openConsole(firm);
                setIssue(null);
              }}
            >
              <LogIn className="size-3.5" />
              Open console
            </Button>
          </>
        }
      >
        {issue ? (
          <div className="space-y-3">
            <div className="rounded-sm border border-border bg-muted/40 px-3 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {issue.name}
              </p>
              <p className="mt-2 text-sm">
                Login ID · <span className="font-mono">{issue.loginId}</span>
              </p>
              <p className="mt-1 text-sm">
                Password · <span className="font-mono text-primary">{issue.secret}</span>
              </p>
              <p className="mt-1 text-sm">
                Cap · <span className="font-mono">{issue.maxClients.toLocaleString('en-IN')} client firms</span>
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              onClick={async () => {
                const ok = await copyToClipboard(
                  `${issue.name}\nCA firm console: #/firm/login\nLogin ID: ${issue.loginId}\nPassword: ${issue.secret}`,
                );
                toast(ok ? 'Super login copied' : 'Copy failed', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy super login
            </Button>
            <p className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              Stored as a digest. The practice has to set its own password the first time it
              signs in, and this dialog is the only place the issued one is ever printed.
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Send these details to the practice. They sign in at the CA firm console and
              create client firms, user IDs and passwords themselves.
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
