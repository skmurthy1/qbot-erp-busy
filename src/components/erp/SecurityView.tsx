import {
  KeyRound,
  Lock,
  ShieldCheck,
  ShieldQuestion,
  Trash2,
  UserCog,
  UserPlus,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ISODate, TenantClient } from '@/types/admin';
import type { CompanyOperator, OperatorRole, Permission } from '@/types/erp';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/date';
import { uid } from '@/lib/id';
import {
  PERMISSIONS,
  ROLES,
  ROLE_RIGHTS,
  digestPin,
  operatorRights,
  pinProblems,
  roleLabel,
  securityPosture,
} from '@/lib/security';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { operatorLock } from '@/services/operators';
import { useOperator } from './OperatorContext';
import { OperatorServerSession } from './OperatorServerSession';

const GROUPS: (typeof PERMISSIONS)[number]['group'][] = [
  'Vouchers',
  'Masters & stock',
  'Compliance',
  'Company',
];

type Draft = {
  id: string | null;
  name: string;
  loginId: string;
  role: OperatorRole;
  pin: string;
  allow: Permission[];
  deny: Permission[];
};

const EMPTY: Draft = {
  id: null,
  name: '',
  loginId: '',
  role: 'data_entry',
  pin: '',
  allow: [],
  deny: [],
};

/**
 * UI-712 / P-210 — Security control. The roster, what each operator may do, and
 * the findings a CA would want closed before staff start entering vouchers.
 */
export function SecurityView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const { operator, signIn } = useOperator();
  const mayManage = !operator || operator.active;

  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<CompanyOperator | null>(null);

  const actor = operator?.name || client.ownerName || 'Owner';
  const posture = useMemo(() => securityPosture(dataset.operators, { today }), [dataset.operators, today]);
  const errors = posture.filter((row) => row.severity === 'error');
  const warns = posture.filter((row) => row.severity === 'warn');

  const openNew = () => {
    setDraft(EMPTY);
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (row: CompanyOperator) => {
    setDraft({
      id: row.id,
      name: row.name,
      loginId: row.loginId,
      role: row.role,
      pin: '',
      allow: row.allow ?? [],
      deny: row.deny ?? [],
    });
    setFormError('');
    setFormOpen(true);
  };

  const toggle = (key: Permission, on: boolean) => {
    setDraft((prev) => {
      const inRole = ROLE_RIGHTS[prev.role].includes(key);
      // A right the role already carries is removed by a denial; one it does not
      // carry is added by a grant. Flipping the same box back clears both.
      const allow = on && !inRole ? [...prev.allow, key] : prev.allow.filter((row) => row !== key);
      const deny = on && inRole ? [...prev.deny, key] : prev.deny.filter((row) => row !== key);
      return { ...prev, allow, deny };
    });
  };

  const save = () => {
    const name = draft.name.trim();
    const loginId = draft.loginId.trim().toLowerCase();
    if (!name) {
      setFormError('The operator needs a name for the audit trail.');
      return;
    }
    if (!loginId) {
      setFormError('A login id is required — it is what the audit trail prints.');
      return;
    }
    const clash = dataset.operators.find(
      (row) => row.loginId.toLowerCase() === loginId && row.id !== draft.id,
    );
    if (clash) {
      setFormError(`“${loginId}” already belongs to ${clash.name}.`);
      return;
    }
    if (!draft.id) {
      const problems = pinProblems(draft.pin, loginId);
      if (problems.length) {
        setFormError(`PIN: ${problems.join(' ')}`);
        return;
      }
    } else if (draft.pin) {
      const problems = pinProblems(draft.pin, loginId);
      if (problems.length) {
        setFormError(`PIN: ${problems.join(' ')}`);
        return;
      }
    }

    const existing = draft.id ? dataset.operators.find((row) => row.id === draft.id) ?? null : null;
    const next: CompanyOperator = {
      id: existing?.id ?? uid('opr'),
      name,
      loginId,
      pinDigest: draft.pin
        ? digestPin(draft.pin, loginId)
        : (existing?.pinDigest ?? digestPin('1234', loginId)),
      role: draft.role,
      active: existing?.active ?? true,
      allow: draft.allow,
      deny: draft.deny,
      createdAt: existing?.createdAt ?? today,
      lastSeenAt: existing?.lastSeenAt,
    };
    if (existing) {
      dispatch({ type: 'operator/update', clientId: client.id, operator: next, actor });
      toast(`${name} updated · ${roleLabel(next.role)}`, 'success');
    } else {
      dispatch({ type: 'operator/create', clientId: client.id, operator: next, actor });
      toast(`${name} added as ${roleLabel(next.role)}`, 'success');
    }
    setFormOpen(false);
  };

  const setActive = (row: CompanyOperator, active: boolean) => {
    dispatch({
      type: 'operator/update',
      clientId: client.id,
      operator: { ...row, active },
      actor,
    });
    if (!active && operator?.id === row.id) standDown();
    toast(`${row.name} ${active ? 'can sign in again' : 'switched off · the login is refused'}`);
  };

  const remove = (row: CompanyOperator) => {
    dispatch({ type: 'operator/delete', clientId: client.id, operatorId: row.id, actor });
    if (operator?.id === row.id) standDown();
    setConfirmDelete(null);
    toast(`${row.name} removed · their entries stay in the audit trail`);
  };

  const rightsOf = (row: CompanyOperator) => operatorRights(row);

  /** Leaving "work as" also clears the server credential; a failed call changes nothing. */
  const standDown = () => {
    signIn(null);
    void operatorLock().catch(() => {});
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card px-4 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <h2 className="font-serif text-lg leading-tight">Security control</h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                {dataset.operators.length} operators on {client.businessName}. A role carries a
                default set of rights; the per-operator grants and denials on top of it are what
                the books enforce when a voucher is saved.
              </p>
            </div>
          </div>
          <Button size="sm" onClick={openNew}>
            <UserPlus className="size-3.5" />
            Add operator
          </Button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs">
          <KeyRound className="size-3.5 text-muted-foreground" />
          {operator ? (
            <span>
              Working as <strong>{operator.name}</strong> · {roleLabel(operator.role)} (
              <span className="font-mono text-[11px]">{operator.loginId}</span>)
            </span>
          ) : (
            <span>
              Working on the <strong>company login</strong> — every right is available and entries
              are recorded against {client.ownerName || 'Owner'}.
            </span>
          )}
          <button
            type="button"
            onClick={() => (operator ? standDown() : openNew())}
            className={cn(buttonClasses({ variant: 'link' }), 'ml-auto text-xs')}
          >
            {operator ? 'Go back to the company login' : 'Sign in as an operator'}
          </button>
        </div>
      </section>

      <OperatorServerSession clientId={client.id} />

      {errors.length || warns.length ? (
        <section className="rounded-sm border border-border bg-card">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
            <ShieldQuestion className="size-4 text-brand-amber" />
            <h2 className="font-serif text-base">What to close before staff start entering</h2>
            <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              {errors.length} urgent · {warns.length} to review
            </span>
          </div>
          <ul className="divide-y divide-border">
            {posture.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <span
                  className={cn(
                    'shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em]',
                    row.severity === 'error'
                      ? 'bg-destructive/10 text-destructive'
                      : row.severity === 'warn'
                        ? 'bg-brand-amber/15 text-brand-amber'
                        : 'bg-muted text-muted-foreground',
                  )}
                >
                  {row.severity === 'error' ? 'urgent' : row.severity === 'warn' ? 'review' : 'note'}
                </span>
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">{row.text}</p>
                <button
                  type="button"
                  onClick={() => {
                    const target = dataset.operators.find((op) => row.id.includes(op.id));
                    if (target) openEdit(target);
                    else openNew();
                  }}
                  className={cn(buttonClasses({ variant: 'link' }), 'shrink-0 text-xs')}
                >
                  {row.fix}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="overflow-hidden rounded-sm border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <Users className="size-4 text-muted-foreground" />
          <h2 className="font-serif text-base">Operators</h2>
        </div>
        {dataset.operators.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">
            No operators yet. Until one is added, anyone holding the company password can do
            anything in these books — add the owner first.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {dataset.operators.map((row) => {
              const rights = rightsOf(row);
              return (
                <li key={row.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {row.name}
                        <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                          {roleLabel(row.role)}
                        </span>
                        {!row.active ? (
                          <span className="flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.14em] text-destructive">
                            <Lock className="size-3" /> switched off
                          </span>
                        ) : null}
                        {operator?.id === row.id ? (
                          <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-primary">
                            signed in
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {row.loginId} · added {formatDate(row.createdAt)} ·{' '}
                        {row.lastSeenAt
                          ? `last seen ${formatDate(row.lastSeenAt.slice(0, 10))}`
                          : 'never signed in'}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {rights.size} of {PERMISSIONS.length} rights
                        {row.allow?.length || row.deny?.length
                          ? ` · ${row.allow?.length ?? 0} granted, ${row.deny?.length ?? 0} taken away beyond ${roleLabel(row.role).toLowerCase()}`
                          : ' from the role default'}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!row.active}
                        onClick={() => {
                          if (operator?.id !== row.id) void operatorLock().catch(() => {});
                          signIn(row.id);
                          toast(`Working as ${row.name} · ${roleLabel(row.role)}`);
                        }}
                      >
                        <UserCog className="size-3.5" />
                        Work as
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => openEdit(row)}>
                        Change
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${row.name}`}
                        onClick={() => setConfirmDelete(row)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2">
                    <Switch
                      checked={row.active}
                      onCheckedChange={(next) => setActive(row, next)}
                      label="Allowed to sign in"
                      description={
                        row.active
                          ? 'The login works and entries carry this name.'
                          : 'The login is refused; anything already entered stays in the books.'
                      }
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="overflow-hidden rounded-sm border border-border bg-card">
        <div className="border-b border-border px-4 py-2.5">
          <h2 className="font-serif text-base">Rights matrix</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            What each operator can actually do, after the role default, the grants and the denials.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                <th className="sticky left-0 z-10 bg-muted/40 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Right
                </th>
                {dataset.operators.map((row) => (
                  <th
                    key={row.id}
                    className="whitespace-nowrap px-3 py-2 text-center font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground"
                  >
                    {row.name.split(' ')[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((group) => (
                <FragmentGroup key={group} group={group} operators={dataset.operators} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Dialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={draft.id ? `Change ${draft.name || 'operator'}` : 'Add an operator'}
        description="The login id and role are what the audit trail prints. Rights start from the role and you can move any one of them."
        size="lg"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setFormOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={save}>
              {draft.id ? 'Save operator' : 'Add operator'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" htmlFor="opr-name">
              <Input
                id="opr-name"
                data-autofocus
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="Meena Iyer"
              />
            </Field>
            <Field label="Login id" htmlFor="opr-login" hint="Lower case, no spaces. Two operators cannot share one.">
              <Input
                id="opr-login"
                value={draft.loginId}
                onChange={(event) =>
                  setDraft({ ...draft, loginId: event.target.value.toLowerCase().replace(/\s+/g, '') })
                }
                placeholder="accounts"
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Role" htmlFor="opr-role" hint={ROLES.find((row) => row.key === draft.role)?.means}>
              <Select
                id="opr-role"
                value={draft.role}
                onChange={(event) => setDraft({ ...draft, role: event.target.value as OperatorRole })}
              >
                {ROLES.map((row) => (
                  <option key={row.key} value={row.key}>
                    {row.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={draft.id ? 'New PIN (leave blank to keep)' : 'Login PIN'}
              htmlFor="opr-pin"
              hint="Four characters or more, no runs, not the login id. Only the digest is stored."
            >
              <Input
                id="opr-pin"
                type="password"
                value={draft.pin}
                onChange={(event) => setDraft({ ...draft, pin: event.target.value })}
                placeholder="••••"
                className="font-mono text-xs"
              />
            </Field>
          </div>

          {formError ? (
            <p className="rounded-sm border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="space-y-3">
            {GROUPS.map((group) => (
              <div key={group}>
                <h4 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  {group}
                </h4>
                <ul className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
                  {PERMISSIONS.filter((row) => row.group === group).map((row) => {
                    const fromRole = ROLE_RIGHTS[draft.role].includes(row.key);
                    const on = fromRole
                      ? !draft.deny.includes(row.key)
                      : draft.allow.includes(row.key);
                    return (
                      <li
                        key={row.key}
                        title={row.means}
                        className="flex items-center justify-between gap-3 rounded-sm border border-border px-2.5 py-1.5"
                      >
                        <span className="min-w-0">
                          <span className="block text-xs">{row.label}</span>
                          <span className="block text-[10px] text-muted-foreground">
                            {fromRole ? 'from the role' : 'not in the role'}
                          </span>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={on}
                          aria-label={row.label}
                          onClick={() => toggle(row.key, on)}
                          disabled={!mayManage}
                          className={cn(
                            'inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50',
                            on ? 'border-primary bg-primary' : 'border-border bg-muted',
                          )}
                        >
                          <span
                            className={cn(
                              'block size-3.5 rounded-full bg-card shadow transition-transform',
                              on ? 'translate-x-[1.15rem]' : 'translate-x-0.5',
                            )}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </Dialog>

      <Dialog
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title="Remove this operator?"
        description={
          confirmDelete
            ? `${confirmDelete.name} will not be able to sign in. Vouchers already recorded against the name stay in the books and in the audit trail.`
            : ''
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(null)}>
              Keep
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => confirmDelete && remove(confirmDelete)}
            >
              Remove operator
            </Button>
          </>
        }
      >
        <p className="text-xs text-muted-foreground">
          Switching the operator off instead keeps the record and refuses the login — that is what
          an auditor expects when a person leaves.
        </p>
      </Dialog>
    </div>
  );
}

function FragmentGroup({
  group,
  operators,
}: {
  group: (typeof PERMISSIONS)[number]['group'];
  operators: CompanyOperator[];
}) {
  const rows = PERMISSIONS.filter((row) => row.group === group);
  return (
    <>
      <tr className="bg-muted/20">
        <td
          colSpan={operators.length + 1}
          className="sticky left-0 px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground"
        >
          {group}
        </td>
      </tr>
      {rows.map((row) => (
        <tr key={row.key} className="border-b border-border/60 last:border-0">
          <th
            scope="row"
            title={row.means}
            className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-normal"
          >
            {row.label}
          </th>
          {operators.map((op) => {
            const on = operatorRights(op).has(row.key);
            return (
              <td key={op.id} className="px-3 py-2 text-center">
                <span
                  className={cn(
                    'font-mono text-xs',
                    on ? 'text-primary' : 'text-muted-foreground/50',
                  )}
                >
                  {on ? '✓' : '—'}
                </span>
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}
