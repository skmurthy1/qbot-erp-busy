import { BookUser, CheckCircle2, Pencil, Plus, Search, Trash2, XCircle } from 'lucide-react';
import { useMemo, useRef, useState, useEffect, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { CreatableSelect } from '@/components/ui/CreatableSelect';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { LedgerAccount, LedgerGroup } from '@/types/erp';
import { cn } from '@/lib/cn';
import { LEDGER_GROUPS, LEDGER_GROUP_LABEL } from '@/lib/constants';
import { uid } from '@/lib/id';
import { formatINRDecimal } from '@/lib/money';
import {
  customGroup,
  customGroupValue,
  ledgerGroupChoices,
  masterListsOf,
  uniqueNames,
} from '@/lib/masterLists';
import {
  EMPTY_ACCOUNT_MASTER,
  INDIAN_STATES,
  PENDING_ACCOUNT_KEY,
  accountFromDraft,
  draftFromAccount,
  gstinError,
  stateName,
  validateAccountDraft,
  type AccountFieldErrors,
  type AccountMasterDraft,
} from '@/lib/accountMaster';
import {
  clearMasterHandoff,
  peekMasterHandoff,
  settleMasterHandoff,
} from '@/lib/masterHandoff';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

const DEALER_TYPES = [
  'Manufacturer',
  'Wholesaler',
  'Retailer',
  'Distributor',
  'Service provider',
  'Importer',
  'Exporter',
  'Composition dealer',
];

function Section({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('rounded-sm border border-border bg-card', className)}>
      <div className="border-b border-border px-4 py-3">
        <h3 className="font-serif text-base leading-tight">{title}</h3>
        {description ? (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="space-y-4 p-4">{children}</div>
    </section>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return (
    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
      {children}
    </p>
  );
}

function sideSelect(
  id: string,
  value: 'dr' | 'cr',
  onChange: (value: 'dr' | 'cr') => void,
  label: string,
) {
  return (
    <Select
      id={id}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value === 'cr' ? 'cr' : 'dr')}
      className="w-[5.5rem] shrink-0 font-mono text-xs"
    >
      <option value="dr">Dr</option>
      <option value="cr">Cr</option>
    </Select>
  );
}

export function AccountMasterView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const { operator, can } = useOperator();
  const mayManage = can('masters.manage');
  const lists = useMemo(() => masterListsOf(dataset), [dataset]);
  const groupChoices = useMemo(
    () =>
      ledgerGroupChoices(
        lists,
        LEDGER_GROUPS.map((group) => ({ value: group, label: LEDGER_GROUP_LABEL[group] })),
      ),
    [lists],
  );

  const [draft, setDraft] = useState<AccountMasterDraft | null>(null);
  const [errors, setErrors] = useState<AccountFieldErrors>({});
  const [gstinCheck, setGstinCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<LedgerGroup | ''>('');
  const [showSystem, setShowSystem] = useState(false);
  /** The voucher this master was opened from, if any — saving returns there. */
  const handoff = useRef(peekMasterHandoff());
  const handoffSettled = useRef(false);

  useEffect(
    () => () => {
      // Leaving the master without saving abandons the return trip.
      if (!handoffSettled.current) clearMasterHandoff();
    },
    [],
  );

  const needle = query.trim().toLowerCase();
  const rows = useMemo(
    () =>
      dataset.accounts
        .filter((account) => {
          if (!showSystem && account.isSystem) return false;
          if (groupFilter && account.group !== groupFilter) return false;
          if (!needle) return true;
          const profile = account.profile ?? {};
          return (
            account.name.toLowerCase().includes(needle) ||
            (account.alias ?? '').toLowerCase().includes(needle) ||
            (account.gstin ?? '').toLowerCase().includes(needle) ||
            (profile.email ?? '').toLowerCase().includes(needle) ||
            (profile.mobile ?? '').includes(needle) ||
            (account.stateCode ? stateName(account.stateCode) : '').toLowerCase().includes(needle)
          );
        })
        .slice()
        .sort((left, right) => left.name.localeCompare(right.name)),
    [dataset.accounts, groupFilter, needle, showSystem],
  );

  const businessAccounts = useMemo(
    () => dataset.accounts.filter((account) => !account.isSystem),
    [dataset.accounts],
  );
  const counts = useMemo(
    () => ({
      debtors: businessAccounts.filter((account) => account.group === 'debtor').length,
      creditors: businessAccounts.filter((account) => account.group === 'creditor').length,
      withGstin: businessAccounts.filter((account) => Boolean(account.gstin)).length,
    }),
    [businessAccounts],
  );

  const update = <K extends keyof AccountMasterDraft>(key: K, value: AccountMasterDraft[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (key === 'gstin') setGstinCheck(null);
  };

  const openCreate = () => {
    if (!mayManage) {
      toast(`${operator?.name ?? 'This operator'} may not change masters — grant Masters & stock.`, 'error');
      return;
    }
    setErrors({});
    setGstinCheck(null);
    setDraft({
      ...EMPTY_ACCOUNT_MASTER,
      stateCode: client.stateCode || '',
      group: 'debtor',
    });
  };

  const openExisting = (account: LedgerAccount) => {
    setErrors({});
    setGstinCheck(null);
    setDraft(draftFromAccount(account));
  };

  useEffect(() => {
    const stored = window.sessionStorage.getItem(PENDING_ACCOUNT_KEY);
    if (!stored) return;
    window.sessionStorage.removeItem(PENDING_ACCOUNT_KEY);
    try {
      const target = JSON.parse(stored) as {
        id?: string;
        create?: boolean;
        draft?: Partial<AccountMasterDraft>;
      };
      if (target.id) {
        const account = dataset.accounts.find((row) => row.id === target.id);
        if (account) openExisting(account);
      } else {
        setErrors({});
        setGstinCheck(null);
        setDraft({
          ...EMPTY_ACCOUNT_MASTER,
          stateCode: client.stateCode || '',
          ...target.draft,
        });
      }
    } catch {
      // A malformed request leaves the list open; there is nothing to restore.
    }
    // The request is read once on arrival, like the item master's pending hand-off.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseGroup = (value: string) => {
    if (value.startsWith('custom:')) {
      const found = customGroup(lists, value);
      // A group created a moment ago is already in the draft; the store catch-up follows.
      if (!found) return;
      setDraft((current) =>
        current ? { ...current, group: found.base, subGroup: found.name } : current,
      );
      return;
    }
    setDraft((current) =>
      current ? { ...current, group: value as LedgerGroup, subGroup: '' } : current,
    );
  };

  const checkGstin = () => {
    if (!draft) return;
    const value = draft.gstin.trim().toUpperCase();
    if (!value) {
      setGstinCheck({ ok: false, message: 'Enter a GSTIN to check.' });
      return;
    }
    const message = gstinError(value);
    if (message) {
      setGstinCheck({ ok: false, message });
      setErrors((current) => ({ ...current, gstin: message }));
      return;
    }
    setGstinCheck({
      ok: true,
      message: `Valid GSTIN · ${stateName(value.slice(0, 2))} (${value.slice(0, 2)})`,
    });
    setErrors((current) => {
      if (!current.gstin) return current;
      const next = { ...current };
      delete next.gstin;
      return next;
    });
  };

  const save = (keepOpen: boolean) => {
    if (!draft) return;
    if (!mayManage) {
      toast(`${operator?.name ?? 'This operator'} may not change masters — grant Masters & stock.`, 'error');
      return;
    }
    const found = validateAccountDraft(draft, dataset.accounts);
    // A legacy master may carry a GSTIN typed before the check existed. Keep it
    // saveable unless this edit actually changes it.
    const stored = draft.id ? dataset.accounts.find((account) => account.id === draft.id) : null;
    if (
      found.gstin &&
      stored?.gstin &&
      stored.gstin.trim().toUpperCase() === draft.gstin.trim().toUpperCase()
    ) {
      delete found.gstin;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      toast('Fix the highlighted fields before saving.', 'error');
      return;
    }
    const account = accountFromDraft({ ...draft, id: draft.id ?? uid('acc') });
    dispatch(
      draft.id
        ? { type: 'account/update', clientId: client.id, account }
        : { type: 'account/create', clientId: client.id, account },
    );
    toast(
      draft.id
        ? `${account.name} updated`
        : `${account.name} added — it is now available to vouchers`,
      'success',
    );
    const returnTo = handoff.current;
    if (returnTo) {
      settleMasterHandoff(returnTo, { id: account.id, name: account.name });
      handoffSettled.current = true;
      setDraft(null);
      setErrors({});
      navigate({ area: 'erp', erpScreen: returnTo.screen });
      return;
    }
    if (keepOpen) {
      setDraft({
        ...EMPTY_ACCOUNT_MASTER,
        country: draft.country,
        stateCode: draft.stateCode,
        group: draft.group,
      });
      setErrors({});
      setGstinCheck(null);
    } else {
      setDraft(null);
    }
  };

  const errorCount = Object.keys(errors).length;

  /* ------------------------------------------------------------- the form */

  if (draft) {
    return (
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save(false);
        }}
      >
        <section className="rounded-sm border border-border bg-card">
          <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Accounts &amp; parties
              </p>
              <h2 className="mt-1 font-serif text-xl leading-tight">
                {draft.id ? `Alter account · ${draft.name || 'unnamed'}` : 'Create account master'}
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                The ledger fields from BUSY's Add Account Master: identity and balances, the
                statutory numbers, contact channels and the optional extra panel. Only name and
                group are required.
              </p>
            </div>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              Quit
            </Button>
          </div>
          {!mayManage ? (
            <p className="border-t border-border bg-brand-amber/10 px-4 py-2 text-xs text-foreground">
              Read-only: {operator?.name ?? 'this operator'} does not have the Masters &amp; stock
              right. The owner can grant it under Security control (Alt+O).
            </p>
          ) : null}
        </section>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Section
            title="General info"
            description="Name, group, opening balances, address, statutory identifiers and the people to call."
          >
            <div className="space-y-3">
              <SubHeading>Identity</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Field label="Name *" htmlFor="account-name" error={errors.name}>
                  <Input
                    data-autofocus
                    id="account-name"
                    value={draft.name}
                    onChange={(event) => update('name', event.target.value)}
                    placeholder="Mehta Garments"
                    aria-invalid={Boolean(errors.name)}
                  />
                </Field>
                <Field label="Alias" htmlFor="account-alias" hint="Short name used on vouchers.">
                  <Input
                    id="account-alias"
                    value={draft.alias}
                    onChange={(event) => update('alias', event.target.value)}
                    placeholder="Mehta"
                  />
                </Field>
                <Field label="Print name" htmlFor="account-print-name" hint="As it should appear on documents.">
                  <Input
                    id="account-print-name"
                    value={draft.printName}
                    onChange={(event) => update('printName', event.target.value)}
                  />
                </Field>
                <Field label="Group *" htmlFor="account-group" error={errors.group}>
                  <CreatableSelect
                    id="account-group"
                    value={
                      draft.subGroup
                        ? (() => {
                            const saved = lists.ledgerGroups.find(
                              (group) => group.name === draft.subGroup,
                            );
                            return saved ? customGroupValue(saved) : draft.group;
                          })()
                        : draft.group
                    }
                    onChange={chooseGroup}
                    options={groupChoices}
                    createLabel="+ Create new group…"
                    create={{
                      title: 'Create ledger group',
                      description:
                        'The new group inherits the balance side and reporting line of the group you choose.',
                      nameLabel: 'Group name',
                      namePlaceholder: 'Delhi debtors',
                      baseLabel: 'Under group',
                      baseOptions: LEDGER_GROUPS.map((group) => ({
                        value: group,
                        label: LEDGER_GROUP_LABEL[group],
                      })),
                      baseDefault: draft.group,
                      existingNames: [
                        ...LEDGER_GROUPS.map((group) => LEDGER_GROUP_LABEL[group]),
                        ...lists.ledgerGroups.map((group) => group.name),
                      ],
                      onCreate: ({ name, base }) => {
                        const id = uid('grp');
                        dispatch({
                          type: 'master/add',
                          clientId: client.id,
                          kind: 'ledgerGroup',
                          name,
                          base: base as LedgerGroup,
                          id,
                          actor: operator?.name || client.ownerName,
                        });
                        setDraft((current) =>
                          current
                            ? { ...current, group: base as LedgerGroup, subGroup: name }
                            : current,
                        );
                        toast(`Group “${name}” added`, 'success');
                        return { value: customGroupValue({ id, name, base: base as LedgerGroup }) };
                      },
                    }}
                  />
                </Field>
                <Field
                  label="Type of dealer"
                  htmlFor="account-dealer-type"
                  hint="BUSY records the trade character here."
                >
                  <CreatableSelect
                    id="account-dealer-type"
                    value={draft.dealerType}
                    onChange={(value) => update('dealerType', value)}
                    options={[
                      { value: '', label: '— not set —' },
                      ...uniqueNames(DEALER_TYPES, lists.dealerTypes).map((type) => ({
                        value: type,
                        label: type,
                      })),
                    ]}
                    createLabel="+ Create new dealer type…"
                    create={{
                      title: 'Create dealer type',
                      nameLabel: 'Dealer type',
                      namePlaceholder: 'Franchisee',
                      existingNames: uniqueNames(DEALER_TYPES, lists.dealerTypes),
                      onCreate: ({ name }) => {
                        dispatch({
                          type: 'master/add',
                          clientId: client.id,
                          kind: 'dealerType',
                          name,
                          actor: operator?.name || client.ownerName,
                        });
                        return { value: name };
                      },
                    }}
                  />
                </Field>
              </div>
            </div>

            <div className="space-y-3">
              <SubHeading>Balances</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Opening balance" htmlFor="account-opening" error={errors.openingBalance}>
                  <div className="flex gap-2">
                    <Input
                      id="account-opening"
                      inputMode="decimal"
                      value={draft.openingBalance}
                      onChange={(event) => update('openingBalance', event.target.value)}
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                    {sideSelect(
                      'account-opening-side',
                      draft.openingType,
                      (value) => update('openingType', value),
                      'Opening balance side',
                    )}
                  </div>
                </Field>
                <Field
                  label="Previous year balance"
                  htmlFor="account-previous-year"
                  error={errors.previousYearBalance}
                >
                  <div className="flex gap-2">
                    <Input
                      id="account-previous-year"
                      inputMode="decimal"
                      value={draft.previousYearBalance}
                      onChange={(event) => update('previousYearBalance', event.target.value)}
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                    {sideSelect(
                      'account-previous-year-side',
                      draft.previousYearType,
                      (value) => update('previousYearType', value),
                      'Previous year balance side',
                    )}
                  </div>
                </Field>
              </div>
            </div>

            <div className="space-y-3">
              <SubHeading>Address &amp; place of supply</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Address 1" htmlFor="account-address1" className="sm:col-span-2">
                  <Input
                    id="account-address1"
                    value={draft.address1}
                    onChange={(event) => update('address1', event.target.value)}
                    placeholder="14, Fashion Street"
                  />
                </Field>
                <Field label="Address 2" htmlFor="account-address2">
                  <Input
                    id="account-address2"
                    value={draft.address2}
                    onChange={(event) => update('address2', event.target.value)}
                  />
                </Field>
                <Field label="Address 3" htmlFor="account-address3">
                  <Input
                    id="account-address3"
                    value={draft.address3}
                    onChange={(event) => update('address3', event.target.value)}
                  />
                </Field>
                <Field label="Address 4" htmlFor="account-address4" className="sm:col-span-2">
                  <Input
                    id="account-address4"
                    value={draft.address4}
                    onChange={(event) => update('address4', event.target.value)}
                  />
                </Field>
                <Field label="Country" htmlFor="account-country">
                  <Input
                    id="account-country"
                    value={draft.country}
                    onChange={(event) => update('country', event.target.value)}
                  />
                </Field>
                <Field label="PIN code" htmlFor="account-pincode" error={errors.pinCode}>
                  <Input
                    id="account-pincode"
                    inputMode="numeric"
                    value={draft.pinCode}
                    onChange={(event) => update('pinCode', event.target.value)}
                    placeholder="411001"
                    className="font-mono"
                  />
                </Field>
                <Field
                  label="State / POS"
                  htmlFor="account-state"
                  hint={draft.stateCode ? `GST state code ${draft.stateCode}` : 'Place of supply.'}
                >
                  <Select
                    id="account-state"
                    value={draft.stateCode}
                    onChange={(event) => update('stateCode', event.target.value)}
                  >
                    <option value="">— select a state —</option>
                    {INDIAN_STATES.map((state) => (
                      <option key={state.code} value={state.code}>
                        {state.name} ({state.code})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Distance (KM)" htmlFor="account-distance" error={errors.distanceKm}>
                  <Input
                    id="account-distance"
                    inputMode="decimal"
                    value={draft.distanceKm}
                    onChange={(event) => update('distanceKm', event.target.value)}
                    placeholder="0"
                    className="font-mono tabular-nums"
                  />
                </Field>
              </div>
            </div>

            <div className="space-y-3">
              <SubHeading>Statutory numbers</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="GSTIN / UIN"
                  htmlFor="account-gstin"
                  error={errors.gstin}
                  hint={
                    gstinCheck ? (
                      <span
                        className={cn(
                          'inline-flex items-center gap-1',
                          gstinCheck.ok ? 'text-emerald-700' : 'text-destructive',
                        )}
                      >
                        {gstinCheck.ok ? (
                          <CheckCircle2 className="size-3.5" />
                        ) : (
                          <XCircle className="size-3.5" />
                        )}
                        {gstinCheck.message}
                      </span>
                    ) : (
                      'Checked offline: format, state code and check character.'
                    )
                  }
                >
                  <div className="flex gap-2">
                    <Input
                      id="account-gstin"
                      value={draft.gstin}
                      onChange={(event) => update('gstin', event.target.value.toUpperCase())}
                      placeholder="27AAPFU0939F1ZV"
                      className="font-mono uppercase"
                      maxLength={15}
                      aria-invalid={Boolean(errors.gstin)}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={checkGstin}
                      className="shrink-0 self-stretch"
                    >
                      Validate
                    </Button>
                  </div>
                </Field>
                <Field label="Aadhaar no." htmlFor="account-aadhaar" error={errors.aadhaar}>
                  <Input
                    id="account-aadhaar"
                    inputMode="numeric"
                    value={draft.aadhaar}
                    onChange={(event) => update('aadhaar', event.target.value)}
                    maxLength={14}
                    className="font-mono"
                  />
                </Field>
                <Field label="TIN" htmlFor="account-tin">
                  <Input
                    id="account-tin"
                    value={draft.tin}
                    onChange={(event) => update('tin', event.target.value)}
                    className="font-mono uppercase"
                  />
                </Field>
                <Field label="Ward" htmlFor="account-ward">
                  <Input
                    id="account-ward"
                    value={draft.ward}
                    onChange={(event) => update('ward', event.target.value)}
                  />
                </Field>
                <Field label="IT PAN" htmlFor="account-pan" error={errors.pan}>
                  <Input
                    id="account-pan"
                    value={draft.pan}
                    onChange={(event) => update('pan', event.target.value.toUpperCase())}
                    maxLength={10}
                    placeholder="AABCM1234K"
                    className="font-mono uppercase"
                  />
                </Field>
              </div>
            </div>

            <div className="space-y-3">
              <SubHeading>Contact</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Field label="E-mail" htmlFor="account-email" error={errors.email}>
                  <Input
                    id="account-email"
                    type="email"
                    value={draft.email}
                    onChange={(event) => update('email', event.target.value)}
                    placeholder="accounts@example.in"
                  />
                </Field>
                <Field label="Mobile no." htmlFor="account-mobile" error={errors.mobile}>
                  <Input
                    id="account-mobile"
                    inputMode="tel"
                    value={draft.mobile}
                    onChange={(event) => update('mobile', event.target.value)}
                    placeholder="98765 43210"
                    className="font-mono"
                  />
                </Field>
                <Field
                  label="WhatsApp no."
                  htmlFor="account-whatsapp"
                  error={errors.whatsapp}
                  hint="Country code without +, e.g. 919876543210."
                >
                  <Input
                    id="account-whatsapp"
                    inputMode="tel"
                    value={draft.whatsapp}
                    onChange={(event) => update('whatsapp', event.target.value)}
                    className="font-mono"
                  />
                </Field>
                <Field label="Tel. no." htmlFor="account-tel" error={errors.tel}>
                  <Input
                    id="account-tel"
                    inputMode="tel"
                    value={draft.tel}
                    onChange={(event) => update('tel', event.target.value)}
                    placeholder="020 2444 1122"
                    className="font-mono"
                  />
                </Field>
                <Field label="Fax" htmlFor="account-fax" error={errors.fax}>
                  <Input
                    id="account-fax"
                    inputMode="tel"
                    value={draft.fax}
                    onChange={(event) => update('fax', event.target.value)}
                    className="font-mono"
                  />
                </Field>
                <Field label="Contact person" htmlFor="account-contact-person">
                  <Input
                    id="account-contact-person"
                    value={draft.contactPerson}
                    onChange={(event) => update('contactPerson', event.target.value)}
                  />
                </Field>
              </div>
            </div>

            <div className="space-y-3">
              <SubHeading>Logistics</SubHeading>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Transport" htmlFor="account-transport">
                  <Input
                    id="account-transport"
                    value={draft.transport}
                    onChange={(event) => update('transport', event.target.value)}
                  />
                </Field>
                <Field label="Station" htmlFor="account-station">
                  <Input
                    id="account-station"
                    value={draft.station}
                    onChange={(event) => update('station', event.target.value)}
                  />
                </Field>
              </div>
            </div>
          </Section>

          <div className="space-y-4">
            <Section
              title="Other info"
              description="Older registrations and the bank mandate for this party."
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="CST no." htmlFor="account-cst">
                  <Input
                    id="account-cst"
                    value={draft.cstNo}
                    onChange={(event) => update('cstNo', event.target.value)}
                    className="font-mono uppercase"
                  />
                </Field>
                <Field label="LST no." htmlFor="account-lst">
                  <Input
                    id="account-lst"
                    value={draft.lstNo}
                    onChange={(event) => update('lstNo', event.target.value)}
                    className="font-mono uppercase"
                  />
                </Field>
                <Field label="LBT no." htmlFor="account-lbt">
                  <Input
                    id="account-lbt"
                    value={draft.lbtNo}
                    onChange={(event) => update('lbtNo', event.target.value)}
                    className="font-mono uppercase"
                  />
                </Field>
                <Field label="IE code" htmlFor="account-ie">
                  <Input
                    id="account-ie"
                    value={draft.ieCode}
                    onChange={(event) => update('ieCode', event.target.value)}
                    className="font-mono uppercase"
                  />
                </Field>
              </div>

              <div className="h-px bg-border" />

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Bank name" htmlFor="account-bank-name" className="sm:col-span-2">
                  <Input
                    id="account-bank-name"
                    value={draft.bankName}
                    onChange={(event) => update('bankName', event.target.value)}
                    placeholder="HDFC Bank"
                  />
                </Field>
                <Field label="Bank A/C no." htmlFor="account-bank-account">
                  <Input
                    id="account-bank-account"
                    value={draft.bankAccountNo}
                    onChange={(event) => update('bankAccountNo', event.target.value)}
                    className="font-mono"
                  />
                </Field>
                <Field label="IFSC code" htmlFor="account-ifsc" error={errors.ifscCode}>
                  <Input
                    id="account-ifsc"
                    value={draft.ifscCode}
                    onChange={(event) => update('ifscCode', event.target.value.toUpperCase())}
                    placeholder="HDFC0001234"
                    maxLength={11}
                    className="font-mono uppercase"
                  />
                </Field>
                <Field label="SWIFT code" htmlFor="account-swift" error={errors.swiftCode} className="sm:col-span-2">
                  <Input
                    id="account-swift"
                    value={draft.swiftCode}
                    onChange={(event) => update('swiftCode', event.target.value.toUpperCase())}
                    placeholder="HDFCINBB"
                    maxLength={11}
                    className="font-mono uppercase"
                  />
                </Field>
              </div>

              <div className="h-px bg-border" />

              <div className="space-y-3">
                <Switch
                  checked={draft.enableEmailQuery}
                  onCheckedChange={(checked) => update('enableEmailQuery', checked)}
                  label="Enable e-mail query"
                  description="Reminders and statements may be sent to the e-mail above."
                />
                <Switch
                  checked={draft.enableSmsQuery}
                  onCheckedChange={(checked) => update('enableSmsQuery', checked)}
                  label="Enable SMS query"
                  description="Balance and bill queries may go to the mobile number."
                />
              </div>
            </Section>

            <Section
              title="Extra info"
              description="BUSY keeps a free-form panel here; use the note plus any labelled fields this party needs."
            >
              <Field label="Notes" htmlFor="account-notes">
                <textarea
                  id="account-notes"
                  value={draft.notes}
                  onChange={(event) => update('notes', event.target.value)}
                  rows={4}
                  placeholder="Credit terms, delivery instructions, anything the ledger should remember."
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                />
              </Field>
              <div className="space-y-2">
                <SubHeading>Additional fields</SubHeading>
                {draft.extraFields.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No extra fields yet — add one when the standard master has no home for a fact.
                  </p>
                ) : (
                  draft.extraFields.map((field, index) => (
                    <div key={index} className="flex items-start gap-2">
                      <Input
                        aria-label={`Extra field ${index + 1} label`}
                        value={field.label}
                        onChange={(event) => {
                          const next = draft.extraFields.map((entry, position) =>
                            position === index ? { ...entry, label: event.target.value } : entry,
                          );
                          update('extraFields', next);
                        }}
                        placeholder="Label"
                        className="w-2/5"
                      />
                      <Input
                        aria-label={`Extra field ${index + 1} value`}
                        value={field.value}
                        onChange={(event) => {
                          const next = draft.extraFields.map((entry, position) =>
                            position === index ? { ...entry, value: event.target.value } : entry,
                          );
                          update('extraFields', next);
                        }}
                        placeholder="Value"
                      />
                      <button
                        type="button"
                        aria-label={`Remove extra field ${index + 1}`}
                        onClick={() =>
                          update(
                            'extraFields',
                            draft.extraFields.filter((_, position) => position !== index),
                          )
                        }
                        className="mt-0.5 rounded-sm p-2 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    update('extraFields', [...draft.extraFields, { label: '', value: '' }])
                  }
                >
                  <Plus className="size-3.5" />
                  Add field
                </Button>
              </div>
            </Section>
          </div>
        </div>

        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-card/95 px-4 py-3 backdrop-blur">
          <p className="text-xs text-muted-foreground" role={errorCount ? 'alert' : undefined}>
            {errorCount
              ? `Fix ${errorCount} highlighted ${errorCount === 1 ? 'field' : 'fields'} before saving.`
              : 'Saved to the chart of accounts; the party then appears on sales vouchers.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setDraft(null)}>
              Quit
            </Button>
            {!draft.id ? (
              <Button variant="secondary" onClick={() => save(true)}>
                Save &amp; new
              </Button>
            ) : null}
            <Button type="submit" disabled={!mayManage}>
              Save
            </Button>
          </div>
        </div>
      </form>
    );
  }

  /* ------------------------------------------------------------- the list */

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Accounts &amp; parties
            </p>
            <h2 className="mt-1 font-serif text-lg leading-tight">Account master</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {businessAccounts.length} accounts · {counts.debtors} debtors · {counts.creditors}{' '}
              creditors · {counts.withGstin} with a GSTIN · as on {today}
            </p>
          </div>
          <Button onClick={openCreate} disabled={!mayManage}>
            <Plus className="size-3.5" />
            New account
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="relative min-w-[15rem] flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, alias, GSTIN, e-mail or state"
              aria-label="Search accounts"
              className="pl-9"
            />
          </div>
          <Select
            aria-label="Filter by group"
            value={groupFilter}
            onChange={(event) => setGroupFilter(event.target.value as LedgerGroup | '')}
            className="h-9 w-auto text-xs"
          >
            <option value="">All groups</option>
            {LEDGER_GROUPS.map((group) => (
              <option key={group} value={group}>
                {LEDGER_GROUP_LABEL[group]}
              </option>
            ))}
          </Select>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={showSystem}
              onChange={(event) => setShowSystem(event.target.checked)}
              className="size-4"
            />
            System ledgers
          </label>
          <p className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            {rows.length} shown
          </p>
        </div>
        {!mayManage ? (
          <p className="border-t border-border bg-brand-amber/10 px-4 py-2 text-xs">
            Read-only: {operator?.name ?? 'this operator'} may not create or change masters.
          </p>
        ) : null}
      </section>

      <Table minWidth={980}>
        <THead>
          <tr>
            <Th>Account</Th>
            <Th>Group</Th>
            <Th>GSTIN</Th>
            <Th>State / POS</Th>
            <Th>Contact</Th>
            <Th align="right">Opening</Th>
            <Th align="right">Actions</Th>
          </tr>
        </THead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <Td className="py-10 text-center text-sm text-muted-foreground" colSpan={7}>
                <div className="flex flex-col items-center gap-2">
                  <BookUser className="size-5 text-muted-foreground" />
                  {businessAccounts.length === 0
                    ? 'No accounts yet — create the first one.'
                    : 'No account matches this search.'}
                </div>
              </Td>
            </tr>
          ) : (
            rows.map((account) => {
              const profile = account.profile ?? {};
              const contact = profile.mobile || profile.email || account.phone || '—';
              return (
                <Tr key={account.id}>
                  <Td>
                    <button
                      type="button"
                      onClick={() => openExisting(account)}
                      className="text-left"
                    >
                      <span className="text-sm hover:underline">{account.name}</span>
                      {account.alias || profile.printName ? (
                        <span className="mt-0.5 block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                          {[account.alias, profile.printName && `prints “${profile.printName}”`]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      ) : null}
                      {account.isSystem ? (
                        <span className="mt-0.5 block font-mono text-[9px] uppercase tracking-[0.12em] text-brand-amber">
                          System ledger
                        </span>
                      ) : null}
                    </button>
                  </Td>
                  <Td>
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {LEDGER_GROUP_LABEL[account.group]}
                      {account.subGroup ? ` · ${account.subGroup}` : ''}
                    </span>
                  </Td>
                  <Td mono>{account.gstin ?? <span className="text-muted-foreground">—</span>}</Td>
                  <Td>
                    {account.stateCode ? (
                      <>
                        <span className="text-xs">{stateName(account.stateCode)}</span>
                        <span className="ml-1 font-mono text-[10px] text-muted-foreground">
                          {account.stateCode}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </Td>
                  <Td className="text-xs">{contact}</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(account.openingBalance)}{' '}
                    <span className="text-[10px] uppercase text-muted-foreground">
                      {account.openingType}
                    </span>
                  </Td>
                  <Td align="right">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Open ${account.name}`}
                      onClick={() => openExisting(account)}
                    >
                      <Pencil className="size-3.5" />
                      Open
                    </Button>
                  </Td>
                </Tr>
              );
            })
          )}
        </tbody>
      </Table>
    </div>
  );
}
