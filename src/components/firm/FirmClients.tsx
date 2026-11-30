import {
  Building2,
  Copy,
  KeyRound,
  LogIn,
  Plus,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { CaFirm, ClientUser, ISODate, PlanTier, TenantClient } from '@/types/admin';
import {
  clientUsers,
  firmCapacity,
  firmClients,
  isValidCredentialPassword,
  isValidLoginId,
  loginIdTaken,
  makeClientUser,
  normalizeLoginId,
  suggestClientLoginId,
} from '@/lib/cafirm';
import { formatDate } from '@/lib/date';
import { credentialProblems } from '@/lib/credentials';
import { uid } from '@/lib/id';
import { INDIAN_STATES } from '@/lib/states';
import { isValidEmail, isValidGstin, isValidMobile } from '@/lib/validation';
import { copyToClipboard, createTenantClient, newCredentialPassword } from '@/services/adminService';
import { buildDataset } from '@/services/seed';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { FirmCredentialsDialog } from './FirmCredentialsDialog';
import { ActAsDialog } from '@/components/admin/ActAsDialog';

interface FirmClientsProps {
  firm: CaFirm;
  today: ISODate;
}

interface CreatedClient {
  client: TenantClient;
  user: ClientUser;
  /**
   * J-3 — the issued secret. The stored `user` carries a digest, so the printed sheet has to come
   * from the draft that was issued a moment ago, and it disappears when this dialog closes.
   */
  secret: string;
}

const EMPTY_DRAFT = {
  businessName: '',
  ownerName: '',
  mobile: '',
  email: '',
  gstin: '',
  stateCode: '27',
  planTier: 'professional' as PlanTier,
  loginId: '',
  password: '',
};

export function FirmClients({ firm, today }: FirmClientsProps) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState({ ...EMPTY_DRAFT });
  const [loginTouched, setLoginTouched] = useState(false);
  const [formError, setFormError] = useState('');
  const [created, setCreated] = useState<CreatedClient | null>(null);
  const [credentialClientId, setCredentialClientId] = useState<string | null>(null);
  // J-5 — a CA-firm visit is surveillance too, so it takes a reason code like the admin path.
  const [actAs, setActAs] = useState<TenantClient | null>(null);

  const capacity = useMemo(
    () => firmCapacity(firm, state.clients),
    [firm, state.clients],
  );

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return firmClients(state.clients, firm.id).filter((client) => {
      if (!needle) return true;
      return (
        client.businessName.toLowerCase().includes(needle) ||
        client.ownerName.toLowerCase().includes(needle) ||
        client.gstin.toLowerCase().includes(needle) ||
        client.mobile.includes(needle)
      );
    });
  }, [firm.id, state.clients, query]);

  const openClient = (client: TenantClient) => {
    setActAs(client);
  };

  const openCreate = () => {
    setDraft({ ...EMPTY_DRAFT, password: newCredentialPassword() });
    setLoginTouched(false);
    setFormError('');
    setCreateOpen(true);
  };

  const updateBusinessName = (value: string) => {
    setDraft((previous) => ({
      ...previous,
      businessName: value,
      loginId: loginTouched
        ? previous.loginId
        : suggestClientLoginId(value, state.caFirms, state.clients),
    }));
  };

  const submit = () => {
    setFormError('');
    const businessName = draft.businessName.trim();
    const ownerName = draft.ownerName.trim();
    const mobile = draft.mobile.replace(/\D/g, '').slice(-10);
    const email = draft.email.trim();
    const gstin = draft.gstin.trim().toUpperCase();
    const loginId = normalizeLoginId(draft.loginId);

    if (capacity.atLimit) {
      setFormError(`This firm has reached its cap of ${capacity.max} client firms.`);
      return;
    }
    if (!businessName) {
      setFormError('Client firm name is required.');
      return;
    }
    if (!ownerName) {
      setFormError('Owner / partner name is required.');
      return;
    }
    if (!isValidMobile(mobile)) {
      setFormError('Enter a valid 10-digit mobile number for the client.');
      return;
    }
    if (email && !isValidEmail(email)) {
      setFormError('The email address does not look valid.');
      return;
    }
    if (gstin && !isValidGstin(gstin)) {
      setFormError('GSTIN must look like 27AABCS1429B1Z1.');
      return;
    }
    if (!isValidLoginId(loginId)) {
      setFormError('User ID needs 3–24 letters, digits, dots, dashes or underscores.');
      return;
    }
    if (loginIdTaken(state.caFirms, state.clients, loginId)) {
      setFormError('That user ID is already taken. Choose another.');
      return;
    }
    if (!isValidCredentialPassword(draft.password)) {
      const problems = credentialProblems(draft.password, loginId);
      setFormError(
        problems.length > 0
          ? `Password: ${problems.join(' ')}`
          : 'Password does not meet the policy.',
      );
      return;
    }

    const plan =
      state.plans.find((candidate) => candidate.tier === draft.planTier) ?? state.plans[0];
    const base = createTenantClient({
      businessName,
      ownerName,
      mobile,
      email,
      gstin,
      stateCode: draft.stateCode,
      plan,
      billingCycle: 'monthly',
      trialDays: state.trialDays,
      existingClientCount: state.clients.length,
      today,
      // The same issued secret opens the portal ID and the user ID; the created dialog is the only
      // place it is ever printed.
      portalPassword: draft.password,
    });
    const user: ClientUser = makeClientUser(
      { name: ownerName, loginId, password: draft.password },
      today,
      uid('usr'),
    );
    const client: TenantClient = {
      ...base,
      caFirmId: firm.id,
      users: [user],
      notes: `Client firm managed by ${firm.name}.`,
    };
    const dataset = buildDataset(client, state.clients.length, 6, today);
    dispatch({ type: 'client/create', client, dataset });
    setCreateOpen(false);
    setCreated({ client, user, secret: draft.password });
    toast(`${businessName} added · user ${user.loginId}`, 'success');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl leading-tight">Client firms</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {capacity.count} of {capacity.max} client firms · {capacity.remaining} slot
            {capacity.remaining === 1 ? '' : 's'} left. Open any firm to post, review or
            file with full access.
          </p>
        </div>
        <Button size="sm" onClick={openCreate} disabled={capacity.atLimit}>
          <Plus className="size-3.5" />
          New client firm
        </Button>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${Math.min(100, (capacity.count / capacity.max) * 100)}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search client firms, owners, GSTIN"
            className="pl-9"
            aria-label="Search client firms"
          />
        </div>
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {rows.length} shown
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-6 py-10 text-center">
          <Building2 className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">No client firms yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Create the first client firm, then share the user ID and password with them.
          </p>
          <Button size="sm" className="mt-4" onClick={openCreate} disabled={capacity.atLimit}>
            <Plus className="size-3.5" />
            New client firm
          </Button>
        </div>
      ) : (
        <Table minWidth={860}>
          <THead>
            <Tr>
              <Th>Client firm</Th>
              <Th>GSTIN / state</Th>
              <Th>Plan</Th>
              <Th>User IDs</Th>
              <Th>Status</Th>
              <Th align="right">Actions</Th>
            </Tr>
          </THead>
          <tbody>
            {rows.map((client) => (
              <Tr key={client.id}>
                <Td>
                  <p className="font-medium">{client.businessName}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {client.ownerName} · {client.mobile} · since {formatDate(client.createdAt)}
                  </p>
                </Td>
                <Td mono>
                  <span className="block text-[11px]">{client.gstin || 'Unregistered'}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {INDIAN_STATES.find((item) => item.code === client.stateCode)?.name ??
                      client.stateCode}
                  </span>
                </Td>
                <Td>
                  <span className="font-mono text-[10px] uppercase tracking-[0.1em]">
                    {state.plans.find((plan) => plan.tier === client.planTier)?.name ??
                      client.planTier}
                  </span>
                </Td>
                <Td>
                  <button
                    type="button"
                    onClick={() => setCredentialClientId(client.id)}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-border px-2 py-1 text-[11px] transition-colors hover:bg-muted"
                  >
                    <Users className="size-3" />
                    {clientUsers(client).length} login
                    {clientUsers(client).length === 1 ? '' : 's'}
                  </button>
                </Td>
                <Td>
                  <span
                    className={
                      client.isActive
                        ? 'font-mono text-[10px] uppercase tracking-[0.12em] text-primary'
                        : 'font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground'
                    }
                  >
                    {client.isActive ? 'Active' : 'Paused'}
                  </span>
                </Td>
                <Td align="right">
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setCredentialClientId(client.id)}
                      title="Manage logins"
                      aria-label={`Manage logins for ${client.businessName}`}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <KeyRound className="size-3.5" />
                    </button>
                    <Button size="sm" variant="secondary" onClick={() => openClient(client)}>
                      <LogIn className="size-3.5" />
                      Open
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New client firm"
        description="The firm is filed under your practice. You choose the login your client will use."
        size="md"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={submit}>
              <Plus className="size-3.5" />
              Create client firm
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Client firm name" htmlFor="firm-client-name" className="sm:col-span-2">
            <Input
              id="firm-client-name"
              data-autofocus
              value={draft.businessName}
              onChange={(event) => updateBusinessName(event.target.value)}
              placeholder="e.g. Kiran Textiles"
            />
          </Field>
          <Field label="Owner / partner" htmlFor="firm-client-owner">
            <Input
              id="firm-client-owner"
              value={draft.ownerName}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, ownerName: event.target.value }))
              }
              placeholder="e.g. Kiran Shah"
            />
          </Field>
          <Field label="Mobile" htmlFor="firm-client-mobile">
            <Input
              id="firm-client-mobile"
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
          <Field label="Email (optional)" htmlFor="firm-client-email">
            <Input
              id="firm-client-email"
              type="email"
              value={draft.email}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, email: event.target.value }))
              }
              placeholder="accounts@client.in"
            />
          </Field>
          <Field label="GSTIN (optional)" htmlFor="firm-client-gstin">
            <Input
              id="firm-client-gstin"
              value={draft.gstin}
              onChange={(event) =>
                setDraft((previous) => ({
                  ...previous,
                  gstin: event.target.value.toUpperCase(),
                }))
              }
              placeholder="27AABCS1429B1Z1"
              className="font-mono uppercase"
            />
          </Field>
          <Field label="State" htmlFor="firm-client-state">
            <Select
              id="firm-client-state"
              value={draft.stateCode}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, stateCode: event.target.value }))
              }
            >
              {INDIAN_STATES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code} · {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Plan" htmlFor="firm-client-plan">
            <Select
              id="firm-client-plan"
              value={draft.planTier}
              onChange={(event) =>
                setDraft((previous) => ({
                  ...previous,
                  planTier: event.target.value as PlanTier,
                }))
              }
            >
              {state.plans
                .filter((plan) => plan.tier !== 'ca_multi_firm')
                .map((plan) => (
                  <option key={plan.tier} value={plan.tier}>
                    {plan.name} · ₹{plan.monthlyPrice}/mo
                  </option>
                ))}
            </Select>
          </Field>

          <div className="sm:col-span-2 mt-1 border-t border-border pt-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Client login
            </p>
          </div>
          <Field label="User ID" htmlFor="firm-client-login">
            <Input
              id="firm-client-login"
              value={draft.loginId}
              onChange={(event) => {
                setLoginTouched(true);
                setDraft((previous) => ({
                  ...previous,
                  loginId: event.target.value.toUpperCase(),
                }));
              }}
              placeholder="KIRAN-TX"
              className="font-mono uppercase tracking-[0.06em]"
            />
          </Field>
          <Field label="Password" htmlFor="firm-client-password">
            <Input
              id="firm-client-password"
              value={draft.password}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, password: event.target.value }))
              }
              placeholder="Minimum 6 characters"
              className="font-mono"
            />
          </Field>

          {formError ? (
            <p role="alert" className="sm:col-span-2 text-xs text-brand-red">
              {formError}
            </p>
          ) : (
            <p className="sm:col-span-2 text-[11px] leading-relaxed text-muted-foreground">
              The client signs in with this user ID and password. You keep full access to
              the books and can rotate credentials at any time.
            </p>
          )}
        </div>
      </Dialog>

      <Dialog
        open={Boolean(created)}
        onClose={() => setCreated(null)}
        title="Client firm created"
        description="Share these credentials with your client."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCreated(null)}>
              Done
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (!created) return;
                setCreated(null);
                openClient(created.client);
              }}
            >
              <LogIn className="size-3.5" />
              Open client
            </Button>
          </>
        }
      >
        {created ? (
          <div className="space-y-3">
            <div className="rounded-sm border border-border bg-muted/40 px-3 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {created.client.businessName}
              </p>
              <p className="mt-2 text-sm">
                Portal ID ·{' '}
                <span className="font-mono">{created.client.credentials.portalId}</span>
              </p>
              <p className="mt-1 text-sm">
                User ID · <span className="font-mono">{created.user.loginId}</span>
              </p>
              <p className="mt-1 text-sm">
                Password · <span className="font-mono text-primary">{created.secret}</span>
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                The same password opens the portal ID and the user ID. It is stored as a digest,
                shown here once, and the client sets their own at first sign-in.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              onClick={async () => {
                const ok = await copyToClipboard(
                  `${created.client.businessName}\nSign in: #/erp/login\nUser ID: ${created.user.loginId}\nPassword: ${created.secret}\nPortal ID: ${created.client.credentials.portalId}`,
                );
                toast(ok ? 'Credentials copied' : 'Copy failed', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy credentials
            </Button>
            <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
              The client can also sign in with their mobile OTP. All posting happens in the
              same books you can open here.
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

      <ActAsDialog
        client={actAs}
        source="cafirm"
        caFirmId={firm.id}
        actorName={firm.name}
        onClose={() => setActAs(null)}
      />
    </div>
  );
}
