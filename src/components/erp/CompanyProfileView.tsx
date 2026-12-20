import { Check } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpPeriod } from '@/types/erp';
import { emailError } from '@/lib/accountMaster';
import {
  companyCodeProblem,
  financialYearChoices,
  normalizeCompanyCode,
  normalizePan,
  panError,
  periodFromFinancialYear,
  profileGstinError,
} from '@/lib/company';
import { financialYearLabel } from '@/lib/date';
import { INDIAN_STATES, stateCodeFromGstin } from '@/lib/states';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

const BUSINESS_TYPES = [
  'Proprietorship',
  'Partnership',
  'LLP',
  'Private Limited',
  'HUF',
  'Trust',
  'Society',
  'Other',
];

interface ProfileDraft {
  businessName: string;
  shortCode: string;
  ownerName: string;
  businessType: string;
  mobile: string;
  email: string;
  gstin: string;
  pan: string;
  address: string;
  addressLine2: string;
  city: string;
  pincode: string;
  stateCode: string;
  fyStart: string;
  periodFrom: string;
  periodTo: string;
  periodLabel: string;
}

type Errors = Partial<Record<keyof ProfileDraft, string>>;

const PROFILE_FIELDS: [keyof TenantClient, string][] = [
  ['businessName', 'Business name'],
  ['shortCode', 'Short code'],
  ['ownerName', 'Owner name'],
  ['businessType', 'Business type'],
  ['mobile', 'Mobile'],
  ['email', 'Email'],
  ['gstin', 'GSTIN'],
  ['pan', 'PAN'],
  ['address', 'Address line 1'],
  ['addressLine2', 'Address line 2'],
  ['city', 'City'],
  ['pincode', 'PIN code'],
  ['stateCode', 'State'],
  ['financialYearStart', 'Books year'],
];

function draftFrom(client: TenantClient, period: ErpPeriod, today: ISODate): ProfileDraft {
  const options = financialYearChoices(today, client.financialYearStart);
  const fyStart = options.find((choice) => choice.start === period.from)?.start ?? '';
  return {
    businessName: client.businessName,
    shortCode: client.shortCode ?? '',
    ownerName: client.ownerName,
    businessType: client.businessType ?? 'Proprietorship',
    mobile: client.mobile ?? '',
    email: client.email ?? '',
    gstin: client.gstin ?? '',
    pan: client.pan ?? '',
    address: client.address ?? '',
    addressLine2: client.addressLine2 ?? '',
    city: client.city ?? '',
    pincode: client.pincode ?? '',
    stateCode: client.stateCode ?? '',
    fyStart,
    periodFrom: period.from,
    periodTo: period.to,
    periodLabel: period.label,
  };
}

function validate(draft: ProfileDraft, takenCodes: string[], savedGstin: string): Errors {
  const errors: Errors = {};
  if (!draft.businessName.trim()) errors.businessName = 'Enter the business name.';
  if (draft.shortCode.trim()) {
    const problem = companyCodeProblem(normalizeCompanyCode(draft.shortCode), takenCodes);
    if (problem) errors.shortCode = problem;
  }
  if (draft.mobile.trim() && !/^\d{10,12}$/.test(draft.mobile.replace(/\D/g, ''))) {
    errors.mobile = 'Enter a 10-digit mobile number.';
  }
  const mail = emailError(draft.email);
  if (mail) errors.email = mail;
  const gst = profileGstinError(draft.gstin, savedGstin);
  if (gst) errors.gstin = gst;
  const pan = panError(draft.pan);
  if (pan) errors.pan = pan;
  if (draft.pincode.trim() && !/^\d{6}$/.test(draft.pincode.trim())) {
    errors.pincode = 'PIN code must be 6 digits.';
  }
  if (!INDIAN_STATES.some((state) => state.code === draft.stateCode)) {
    errors.stateCode = 'Select the state.';
  }
  if (!draft.periodFrom) errors.periodFrom = 'Books period start is required.';
  if (!draft.periodTo) errors.periodTo = 'Books period end is required.';
  if (draft.periodFrom && draft.periodTo && draft.periodFrom > draft.periodTo) {
    errors.periodTo = 'The period start must be on or before the end date.';
  }
  return errors;
}

const text = (value: unknown) => (value === undefined || value === null ? '' : String(value));

/**
 * Company profile — the firm's own details and its books year, edited in one place.
 * Saving writes the company record (audited) and, when the period changed, the
 * workspace period through the same action the Alt+F2 period button uses.
 */
export function CompanyProfileView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);
  const period = dataset.period;

  const initial = useMemo(() => draftFrom(client, period, today), [client, period, today]);
  const [draft, setDraft] = useState<ProfileDraft>(() => initial);
  const [errors, setErrors] = useState<Errors>({});

  // A cloud sync or another tab can replace the company record while this screen is
  // open; adopt the saved values only when the operator has not started editing.
  const lastInitial = useRef(initial);
  useEffect(() => {
    const previous = lastInitial.current;
    lastInitial.current = initial;
    setDraft((current) => (JSON.stringify(current) === JSON.stringify(previous) ? initial : current));
  }, [initial]);

  const canManage = can('masters.manage');
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const fyOptions = useMemo(
    () => financialYearChoices(today, client.financialYearStart),
    [today, client.financialYearStart],
  );

  const patch = (next: Partial<ProfileDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setErrors((current) => {
      const keys = Object.keys(next) as (keyof ProfileDraft)[];
      if (!keys.some((key) => current[key])) return current;
      const nextErrors = { ...current };
      for (const key of keys) delete nextErrors[key];
      return nextErrors;
    });
  };

  const onGstin = (value: string) => {
    const gstin = value.toUpperCase();
    const stateCode = stateCodeFromGstin(gstin);
    patch(stateCode ? { gstin, stateCode } : { gstin });
  };

  const onFinancialYear = (start: string) => {
    if (!start) {
      patch({ fyStart: '' });
      return;
    }
    const next = periodFromFinancialYear(start as ISODate);
    patch({ fyStart: start, periodFrom: next.from, periodTo: next.to, periodLabel: next.label });
  };

  const onPeriodFrom = (from: string) => {
    const previousAuto = !draft.periodLabel.trim() || draft.periodLabel === `FY ${financialYearLabel(draft.periodFrom)}`;
    const matched = fyOptions.find((choice) => choice.start === from)?.start ?? '';
    patch({
      periodFrom: from,
      fyStart: matched,
      periodLabel: previousAuto && from ? `FY ${financialYearLabel(from)}` : draft.periodLabel,
    });
  };

  const save = () => {
    if (!canManage) {
      toast(`${operator?.name ?? 'This role'} cannot change the company profile.`, 'error');
      return;
    }
    const takenCodes = state.clients
      .filter((row) => row.id !== client.id)
      .map((row) => row.shortCode ?? '')
      .filter(Boolean);
    const found = validate(draft, takenCodes, client.gstin ?? '');
    setErrors(found);
    if (Object.keys(found).length > 0) {
      toast('Fix the highlighted fields before saving.', 'error');
      return;
    }

    const actor = operator?.name || client.ownerName;
    const profilePatch: Partial<TenantClient> = {
      businessName: draft.businessName.trim(),
      shortCode: normalizeCompanyCode(draft.shortCode) || undefined,
      ownerName: draft.ownerName.trim(),
      businessType: draft.businessType,
      mobile: draft.mobile.trim(),
      email: draft.email.trim(),
      gstin: draft.gstin.trim().toUpperCase(),
      pan: normalizePan(draft.pan) || undefined,
      stateCode: draft.stateCode,
      address: draft.address.trim() || undefined,
      addressLine2: draft.addressLine2.trim() || undefined,
      city: draft.city.trim() || undefined,
      pincode: draft.pincode.trim() || undefined,
      financialYearStart: draft.fyStart ? (draft.fyStart as ISODate) : client.financialYearStart,
    };
    const changedFields = PROFILE_FIELDS.filter(
      ([key]) => text(profilePatch[key]) !== text(client[key]),
    ).map(([, label]) => label);

    const nextPeriod: ErpPeriod = {
      from: draft.periodFrom as ISODate,
      to: draft.periodTo as ISODate,
      label: draft.periodLabel.trim() || `FY ${financialYearLabel(draft.periodFrom as ISODate)}`,
    };
    const periodChanged =
      nextPeriod.from !== period.from || nextPeriod.to !== period.to || nextPeriod.label !== period.label;

    if (changedFields.length > 0) {
      dispatch({
        type: 'client/profile',
        clientId: client.id,
        patch: profilePatch,
        actor,
        detail: `Updated ${changedFields.join(', ')}`,
      });
    }
    if (periodChanged) {
      dispatch({ type: 'period/set', clientId: client.id, period: nextPeriod, actor });
    }
    setDraft({
      ...draft,
      businessName: profilePatch.businessName ?? '',
      shortCode: profilePatch.shortCode ?? '',
      ownerName: profilePatch.ownerName ?? '',
      mobile: profilePatch.mobile ?? '',
      email: profilePatch.email ?? '',
      gstin: profilePatch.gstin ?? '',
      pan: profilePatch.pan ?? '',
      address: profilePatch.address ?? '',
      addressLine2: profilePatch.addressLine2 ?? '',
      city: profilePatch.city ?? '',
      pincode: profilePatch.pincode ?? '',
      periodFrom: nextPeriod.from,
      periodTo: nextPeriod.to,
      periodLabel: nextPeriod.label,
    });
    setErrors({});
    toast(
      periodChanged
        ? `Company profile saved. Books period set to ${nextPeriod.label}.`
        : 'Company profile saved.',
      'success',
    );
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Company · {client.businessName}
            {client.gstin ? ` · ${client.gstin}` : ''}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Company profile</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            The company’s own details — name, registration numbers, address — and the books year
            and period. These print on invoices, feed the GST screens, and the top bar follows
            this name.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} disabled={!canManage || !dirty}>
            <Check className="mr-1 size-4" aria-hidden />
            Save
          </Button>
        </div>
      </header>

      {!canManage ? (
        <p className="rounded-sm border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {operator?.name ?? 'This role'} can read the company profile but not change it. A role
          with company-settings rights can save.
        </p>
      ) : null}

      <section className="space-y-3 rounded-sm border border-border bg-card p-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Company details
          </p>
          <p className="text-xs text-muted-foreground">
            Printed as the seller on invoices and used by GST returns and e-invoices.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Business name" htmlFor="profile-business-name" error={errors.businessName}>
            <Input
              id="profile-business-name"
              value={draft.businessName}
              onChange={(event) => patch({ businessName: event.target.value })}
              placeholder="e.g. Dolphin Traders"
            />
          </Field>
          <Field
            label="Short code"
            htmlFor="profile-short-code"
            error={errors.shortCode}
            hint="Up to 8 letters or digits, shown in the company list (Alt+F3)."
          >
            <Input
              id="profile-short-code"
              value={draft.shortCode}
              onChange={(event) => patch({ shortCode: event.target.value })}
              placeholder="DOL"
            />
          </Field>
          <Field label="Owner / proprietor name" htmlFor="profile-owner-name" error={errors.ownerName}>
            <Input
              id="profile-owner-name"
              value={draft.ownerName}
              onChange={(event) => patch({ ownerName: event.target.value })}
              placeholder="e.g. Kavya S"
            />
          </Field>
          <Field label="Business type" htmlFor="profile-business-type">
            <Select
              id="profile-business-type"
              value={draft.businessType}
              onChange={(event) => patch({ businessType: event.target.value })}
            >
              {BUSINESS_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Mobile" htmlFor="profile-mobile" error={errors.mobile}>
            <Input
              id="profile-mobile"
              inputMode="tel"
              value={draft.mobile}
              onChange={(event) => patch({ mobile: event.target.value })}
              placeholder="10-digit mobile number"
            />
          </Field>
          <Field label="Email" htmlFor="profile-email" error={errors.email}>
            <Input
              id="profile-email"
              type="email"
              value={draft.email}
              onChange={(event) => patch({ email: event.target.value })}
              placeholder="name@example.in"
            />
          </Field>
          <Field
            label="GSTIN"
            htmlFor="profile-gstin"
            error={errors.gstin}
            hint="15 characters. A valid GSTIN sets the state from its first two digits."
          >
            <Input
              id="profile-gstin"
              value={draft.gstin}
              maxLength={15}
              onChange={(event) => onGstin(event.target.value)}
              placeholder="29AABCS1429B1Z1"
            />
          </Field>
          <Field
            label="PAN"
            htmlFor="profile-pan"
            error={errors.pan}
            hint="10 characters: five letters, four digits, then one letter."
          >
            <Input
              id="profile-pan"
              value={draft.pan}
              maxLength={10}
              onChange={(event) => patch({ pan: normalizePan(event.target.value) })}
              placeholder="AAPFU0939F"
            />
          </Field>
          <Field label="Address line 1" htmlFor="profile-address" className="sm:col-span-2">
            <Input
              id="profile-address"
              value={draft.address}
              onChange={(event) => patch({ address: event.target.value })}
              placeholder="Door no., building, street"
            />
          </Field>
          <Field label="Address line 2" htmlFor="profile-address-line2" className="sm:col-span-2">
            <Input
              id="profile-address-line2"
              value={draft.addressLine2}
              onChange={(event) => patch({ addressLine2: event.target.value })}
              placeholder="Area, landmark"
            />
          </Field>
          <Field label="City" htmlFor="profile-city">
            <Input
              id="profile-city"
              value={draft.city}
              onChange={(event) => patch({ city: event.target.value })}
              placeholder="e.g. Belagavi"
            />
          </Field>
          <Field label="PIN code" htmlFor="profile-pincode" error={errors.pincode}>
            <Input
              id="profile-pincode"
              inputMode="numeric"
              maxLength={6}
              value={draft.pincode}
              onChange={(event) => patch({ pincode: event.target.value })}
              placeholder="590001"
            />
          </Field>
          <Field label="State" htmlFor="profile-state" error={errors.stateCode} className="sm:col-span-2">
            <Select
              id="profile-state"
              value={draft.stateCode}
              onChange={(event) => patch({ stateCode: event.target.value })}
            >
              <option value="">Select state…</option>
              {INDIAN_STATES.map((entry) => (
                <option key={entry.code} value={entry.code}>
                  {entry.code} · {entry.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </section>

      <section className="space-y-3 rounded-sm border border-border bg-card p-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Books year and period
          </p>
          <p className="text-xs text-muted-foreground">
            Which financial year the books are kept for, or pick any period of books.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Books of which year" htmlFor="profile-fy">
            <Select
              id="profile-fy"
              value={draft.fyStart}
              onChange={(event) => onFinancialYear(event.target.value)}
            >
              {!draft.fyStart ? <option value="">Custom period</option> : null}
              {fyOptions.map((choice) => (
                <option key={choice.start} value={choice.start}>
                  {choice.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Period from" htmlFor="profile-period-from" error={errors.periodFrom}>
            <Input
              id="profile-period-from"
              type="date"
              value={draft.periodFrom}
              onChange={(event) => onPeriodFrom(event.target.value)}
            />
          </Field>
          <Field label="Period to" htmlFor="profile-period-to" error={errors.periodTo}>
            <Input
              id="profile-period-to"
              type="date"
              value={draft.periodTo}
              onChange={(event) => patch({ periodTo: event.target.value })}
            />
          </Field>
          <Field
            label="Period label"
            htmlFor="profile-period-label"
            hint="Auto-filled from the year; edit it if you wish."
          >
            <Input
              id="profile-period-label"
              value={draft.periodLabel}
              onChange={(event) => patch({ periodLabel: event.target.value })}
            />
          </Field>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Saving changes the working period for the day book, statements, budgets and GST — the
          same as the period button in the top bar (Alt+F2) — and is written to the audit trail.
          Vouchers dated outside the period are kept; to stop entries on old dates use Security
          control’s period lock.
        </p>
      </section>
    </section>
  );
}
