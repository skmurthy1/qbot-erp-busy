import { Building2, Copy, KeyRound, LogIn, Mail, Plus, Power } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import type { CaFirm, ISODate } from '@/types/admin';
import {
  firmClients,
  firmEmailTaken,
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
  // The record email is the console sign-in address, so it has to be changeable without re-creating
  // the practice.
  const [emailEdit, setEmailEdit] = useState<{ id: string; name: string } | null>(null);
  const [emailDraft, setEmailDraft] = useState('');
  const [emailError, setEmailError] = useState('');

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return state.caFirms.filter((firm) => {
      if (!needle) return true;
      return (
        firm.name.toLowerCase().includes(needle) ||
        firm.loginId.toLowerCase().includes(needle) ||
        firm.ownerName.toLowerCase().includes(needle) ||
        firm.email.toLowerCase().includes(needle) ||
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

  const openEmailEdit = (firm: CaFirm) => {
    setEmailDraft(firm.email);
    setEmailError('');
    setEmailEdit({ id: firm.id, name: firm.name });
  };

  const saveEmailEdit = () => {
    if (!emailEdit) return;
    const value = emailDraft.trim();
    if (!isValidEmail(value)) {
      setEmailError('Enter the email address the practice signs in with.');
      return;
    }
    if (firmEmailTaken(state.caFirms, value, emailEdit.id)) {
      setEmailError('Another CA firm already signs in with that address.');
      return;
    }
    dispatch({ type: 'cafirm/update', id: emailEdit.id, patch: { email: value } });
    toast(`${emailEdit.name} signs in with ${value}`, 'success');
    setEmailEdit(null);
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
    if (!email) {
      setFormError('The sign-in email is required. It is the address the practice opens its console with.');
      return;
    }
    if (!isValidEmail(email)) {
      setFormError('The email address does not look valid.');
      return;
    }
    if (firmEmailTaken(state.caFirms, email)) {
      setFormError('Another CA firm already signs in with that email.');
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
    toast(`${firm.name} created · signs in with ${firm.email}`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl leading-tight">CA firms</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            A practice opens its console with the email on its record. The firm then creates
            client books (up to {MAX_FIRM_CLIENTS.toLocaleString('en-IN')} per firm) and manages
            their user IDs.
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
          placeholder="Search CA firms, emails or partners"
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
            Add the first chartered accountant practice and set its sign-in email.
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
                            // Only the sign-in address is copied. There is nothing secret left in
                            // the row to copy, and a password that travels in a clipboard is the
                            // one that ends up in a group chat.
                            const ok = await copyToClipboard(
                              `${firm.name} · CA console at #/erp/login · ${
                                firm.email
                                  ? `sign in with ${firm.email}`
                                  : 'no sign-in email on this record yet'
                              }`,
                            );
                            toast(
                              ok ? 'Console sign-in details copied' : 'Copy failed',
                              ok ? 'success' : 'error',
                            );
                          }}
                          aria-label="Copy console sign-in details"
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
                          onClick={() => openEmailEdit(firm)}
                          title="Change the console sign-in email"
                          aria-label={`Change sign-in email for ${firm.name}`}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Mail className="size-3.5" />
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
        description="The email on this record is how the practice opens its console. They manage their own client firms."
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
          <Field label="Console sign-in email" htmlFor="ca-email">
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
              firms. On this site the practice signs in with the email above; the login ID and
              password open a console on a copy the practice hosts itself.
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
                Sign in with ·{' '}
                <span className="font-mono">
                  {state.caFirms.find((candidate) => candidate.id === issue.firmId)?.email ||
                    'no email on this record yet'}
                </span>
              </p>
              <p className="mt-1 text-sm">
                Firm ID · <span className="font-mono">{issue.loginId}</span>
              </p>
              <p className="mt-1 text-sm">
                Console password · <span className="font-mono text-primary">{issue.secret}</span>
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
                const email = state.caFirms.find((candidate) => candidate.id === issue.firmId)?.email;
                const ok = await copyToClipboard(
                  `${issue.name}\nCA console: sign in at #/erp/login${
                    email ? ` with ${email}` : ''
                  }\nFirm ID: ${issue.loginId}\nConsole password: ${issue.secret}`,
                );
                toast(ok ? 'Console details copied' : 'Copy failed', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy console details
            </Button>
            <p className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              The password is stored as a digest, and this dialog is the only place the issued one
              is ever printed. It opens a console on a copy of CloudBills that the practice hosts
              itself. On this site the console opens at the same sign-in form with the email on this
              record and that account&apos;s own CloudBills password.
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Send these details to the practice. It signs in at the ordinary CloudBills login with
              the email on its record, then creates client firms, user IDs and passwords itself.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(emailEdit)}
        onClose={() => setEmailEdit(null)}
        title="Console sign-in email"
        description={emailEdit?.name}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setEmailEdit(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveEmailEdit}>
              <Mail className="size-3.5" />
              Save email
            </Button>
          </>
        }
      >
        <Field label="Email the practice signs in with" htmlFor="ca-email-edit">
          <Input
            id="ca-email-edit"
            type="email"
            data-autofocus
            value={emailDraft}
            onChange={(event) => {
              setEmailDraft(event.target.value);
              setEmailError('');
            }}
            placeholder="partner@capractice.in"
          />
        </Field>
        {emailError ? (
          <p role="alert" className="mt-2 text-xs text-brand-red">
            {emailError}
          </p>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Use the address on the practice&apos;s CloudBills account — that account&apos;s own
            password opens the console. Once an email sits on a firm record, signing in with it
            opens the console instead of that account&apos;s books.
          </p>
        )}
      </Dialog>
    </div>
  );
}
