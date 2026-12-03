import { Building2, LoaderCircle, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import type { ISODate, TenantClient } from '@/types/admin';
import { cn } from '@/lib/cn';
import {
  companyCodeProblem,
  defaultFinancialYearStart,
  normalizeCompanyCode,
  suggestCompanyCode,
} from '@/lib/company';
import { companyStatusOf } from '@/lib/companyLifecycle';
import { INDIAN_STATES } from '@/lib/states';
import { isValidGstin } from '@/lib/validation';

export interface CompanyCreateValues {
  name: string;
  code: string;
  fyStart: ISODate;
  stateCode: string;
  gstin: string;
  address: string;
  copyMasters: boolean;
}

interface CompanySelectDialogProps {
  open: boolean;
  onClose: () => void;
  clients: TenantClient[];
  currentId: string;
  today: ISODate;
  locked: boolean;
  switchingId?: string | null;
  onCreate: (values: CompanyCreateValues) => { error?: string };
  onSwitch: (client: TenantClient) => void;
}

function statusLabel(client: TenantClient): string {
  if (!client.isActive) return 'Inactive';
  const status = companyStatusOf(client);
  return status === 'active' ? 'Open' : status === 'shut' ? 'Shut' : 'Archived';
}

/**
 * F3. The list every company in this account opens from, with a search box and the
 * create form beside it. Switching is a workspace load, not a view filter: each
 * company owns a separate books slice, so the ledgers and vouchers of the other
 * company are not even readable from here.
 */
export function CompanySelectDialog({
  open,
  onClose,
  clients,
  currentId,
  today,
  locked,
  switchingId = null,
  onCreate,
  onSwitch,
}: CompanySelectDialogProps) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeEdited, setCodeEdited] = useState(false);
  const [fyStart, setFyStart] = useState<ISODate>(() => defaultFinancialYearStart(today));
  const [stateCode, setStateCode] = useState('27');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [copyMasters, setCopyMasters] = useState(false);
  const [error, setError] = useState('');

  const takenCodes = useMemo(
    () => clients.map((entry) => entry.shortCode || entry.credentials.portalId),
    [clients],
  );
  const takenNames = useMemo(
    () => clients.map((entry) => entry.businessName.trim().toLowerCase()),
    [clients],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return clients;
    return clients.filter((entry) =>
      `${entry.businessName} ${entry.shortCode ?? ''} ${entry.credentials.portalId}`
        .toLowerCase()
        .includes(needle),
    );
  }, [clients, query]);

  const resetForm = () => {
    setCreating(false);
    setName('');
    setCode('');
    setCodeEdited(false);
    setFyStart(defaultFinancialYearStart(today));
    setStateCode('27');
    setGstin('');
    setAddress('');
    setCopyMasters(false);
    setError('');
  };

  const startCreating = () => {
    resetForm();
    setCreating(true);
  };

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Company name is required.');
      return;
    }
    if (takenNames.includes(trimmed.toLowerCase())) {
      setError(`${trimmed} already exists in this account.`);
      return;
    }
    const codeProblem = companyCodeProblem(code, takenCodes);
    if (codeProblem) {
      setError(codeProblem);
      return;
    }
    if (gstin.trim() && !isValidGstin(gstin)) {
      setError('GSTIN must look like 27AABCS1429B1Z1.');
      return;
    }
    if (!fyStart) {
      setError('Choose the day the financial year starts.');
      return;
    }
    const result = onCreate({
      name: trimmed,
      code: normalizeCompanyCode(code),
      fyStart,
      stateCode,
      gstin: gstin.trim().toUpperCase(),
      address: address.trim(),
      copyMasters,
    });
    if (result.error) {
      setError(result.error);
      return;
    }
    resetForm();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Select company"
      description="F3 opens the company list the way Tally does. Each company keeps its own books, masters and print settings."
      size="md"
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        {locked ? (
          <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-3 py-2 text-xs">
            Company switching is locked while an administrator is viewing this workspace.
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[12rem] flex-1">
            <span className="sr-only">Search companies</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="company-search"
              data-autofocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name or code"
              className="pl-8"
            />
          </label>
          {!creating ? (
            <Button size="sm" variant="secondary" onClick={startCreating} disabled={locked}>
              <Plus className="size-3.5" />
              Create new company
            </Button>
          ) : null}
        </div>

        {creating ? (
          <div className="space-y-3 rounded-sm border border-border bg-muted/30 p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Company name" htmlFor="company-name">
                <Input
                  data-autofocus
                  id="company-name"
                  value={name}
                  onChange={(event) => {
                    const next = event.target.value;
                    setName(next);
                    if (!codeEdited) setCode(suggestCompanyCode(next, takenCodes));
                    setError('');
                  }}
                  placeholder="Mehta Textiles"
                />
              </Field>
              <Field
                label="Short code"
                htmlFor="company-code"
                hint="Letters and digits, unique in this account."
              >
                <Input
                  id="company-code"
                  value={code}
                  onChange={(event) => {
                    setCodeEdited(true);
                    setCode(normalizeCompanyCode(event.target.value));
                    setError('');
                  }}
                  placeholder="MT"
                  className="font-mono uppercase"
                />
              </Field>
              <Field label="Financial year starts" htmlFor="company-fy-start">
                <Input
                  id="company-fy-start"
                  type="date"
                  value={fyStart}
                  onChange={(event) => setFyStart(event.target.value as ISODate)}
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="State" htmlFor="company-state">
                <Select
                  id="company-state"
                  value={stateCode}
                  onChange={(event) => setStateCode(event.target.value)}
                >
                  {INDIAN_STATES.map((state) => (
                    <option key={state.code} value={state.code}>
                      {state.code} — {state.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="GSTIN (optional)" htmlFor="company-gstin">
                <Input
                  id="company-gstin"
                  value={gstin}
                  onChange={(event) => {
                    setGstin(event.target.value.toUpperCase().slice(0, 15));
                    setError('');
                  }}
                  placeholder="27AABCM1234K1Z5"
                  className="font-mono text-xs uppercase"
                />
              </Field>
              <Field label="Address (optional)" htmlFor="company-address">
                <Input
                  id="company-address"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="14, Fashion Street, Pune"
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                id="company-copy-masters"
                type="checkbox"
                checked={copyMasters}
                onChange={(event) => setCopyMasters(event.target.checked)}
                className="size-3.5 accent-[var(--color-primary)]"
              />
              Copy masters from the company that is open (ledgers, items, units, godowns)
            </label>
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submit}>
                Create company
              </Button>
              <Button size="sm" variant="secondary" onClick={resetForm}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        <ul className="divide-y divide-border rounded-sm border border-border">
          {filtered.map((entry) => {
            const current = entry.id === currentId;
            const switching = entry.id === switchingId;
            const disabled = current || locked || !entry.isActive || Boolean(switchingId);
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSwitch(entry)}
                  className={cn(
                    'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
                    disabled ? 'cursor-default' : 'hover:bg-muted/60',
                    !entry.isActive && 'opacity-60',
                  )}
                >
                  <Building2
                    className={cn(
                      'size-4 shrink-0',
                      current ? 'text-primary' : 'text-muted-foreground',
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{entry.businessName}</span>
                    <span className="block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      {entry.shortCode ?? entry.credentials.portalId} · {statusLabel(entry)}
                      {entry.gstin ? ` · GSTIN ${entry.gstin}` : ''}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em]',
                      current ? 'text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {switching ? (
                      <>
                        <LoaderCircle className="size-3 animate-spin" aria-hidden />
                        Switching…
                      </>
                    ) : current ? (
                      'Current'
                    ) : (
                      'Open'
                    )}
                  </span>
                </button>
              </li>
            );
          })}
          {filtered.length === 0 ? (
            <li className="px-3 py-4 text-center text-xs text-muted-foreground">
              No company matches “{query.trim()}”.
            </li>
          ) : null}
        </ul>
      </div>
    </Dialog>
  );
}
