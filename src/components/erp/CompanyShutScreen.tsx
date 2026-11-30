import { Archive, DoorClosed, DoorOpen, Plus } from 'lucide-react';
import { useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { navigate } from '@/lib/route';
import {
  availableTransitions,
  companyStatusOf,
  shutSpan,
  transitionProblem,
} from '@/lib/companyLifecycle';
import { nowISO } from '@/lib/date';
import { useAppDispatch } from '@/state/AppStateProvider';
import type { TenantClient } from '@/types/admin';

/**
 * P-008 / P-197 (UI-015, UI-213) — the company gate. When the books are shut or
 * archived the ERP screens are replaced by this panel: the data is untouched,
 * nothing can be entered, and the way back in is a deliberate action that the
 * audit trail records with who took it and why.
 */
export function CompanyShutScreen({
  client,
  today,
}: {
  client: TenantClient;
  today: string;
}) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const status = companyStatusOf(client);
  const [reason, setReason] = useState('');
  const transitions = availableTransitions(client, true);

  const run = (id: (typeof transitions)[number]['id']) => {
    const rule = transitions.find((row) => row.id === id);
    if (!rule) return;
    const problems = transitionProblem(client, id, { reason });
    if (problems.length) {
      toast(problems[0], 'error');
      return;
    }
    dispatch({
      type: 'client/companyStatus',
      id: client.id,
      transition: id,
      reason: reason.trim() || undefined,
      at: nowISO(),
      actor: client.ownerName || 'Owner',
    });
    setReason('');
    toast(
      id === 'reopen'
        ? `${client.businessName} reopened — the day book is live again and the shut stays in the audit trail (P-197)`
        : id === 'restore'
          ? `${client.businessName} restored from the archive exactly as it was left (P-008)`
          : `${client.businessName} ${rule.to} · ${rule.note}`,
      'success',
    );
    if (id === 'reopen' || id === 'restore') {
      navigate({ area: 'erp', erpScreen: 'dashboard' });
    }
  };

  const archived = status === 'archived';

  return (
    <PaperBackground>
      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
        <div className="flex items-center justify-between py-5">
          <a href="#/" aria-label="Nexora Books home">
            <BrandLockup size={26} wordmarkClassName="text-lg" />
          </a>
          <a
            href="#/"
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground hover:text-foreground"
          >
            Public site
          </a>
        </div>

        <div className="flex flex-1 items-center justify-center pb-20">
          <div className="w-full max-w-xl rounded-sm border border-border bg-card p-6 shadow-sm">
            <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-brand-red">
              {archived ? <Archive className="size-3.5" /> : <DoorClosed className="size-3.5" />}
              {archived ? 'Company archived' : 'Company shut'}
            </p>
            <h1 className="mt-2 font-serif text-2xl leading-tight">{client.businessName}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {archived
                ? 'This company is off the working list. Its vouchers, ledgers and audit trail are kept for the retention period and remain exportable, but nothing can be entered until it is restored (P-008).'
                : `The books are closed for the day${
                    client.shutAt ? ` — ${shutSpan(client.shutAt, nowISO())}` : ''
                  }. Everything is still here; entry resumes the moment the company is reopened (Alt+F4, P-197).`}
            </p>

            {client.shutReason ? (
              <p className="mt-3 rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Reason on record · {client.shutReason}
              </p>
            ) : null}

            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              <div>
                <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Books as at
                </dt>
                <dd className="mt-0.5">{today}</dd>
              </div>
              <div>
                <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  GSTIN
                </dt>
                <dd className="mt-0.5 font-mono">{client.gstin}</dd>
              </div>
            </dl>

            <div className="mt-5 space-y-4">
              {transitions.map((rule) => (
                <div key={rule.id} className="rounded-sm border border-border px-3.5 py-3">
                  <p className="text-sm font-medium">{rule.label}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {rule.note}
                  </p>
                  {rule.needsReason ? (
                    <Field
                      label="Reason"
                      hint="Kept with the audit entry — required before the company leaves the list."
                    >
                      <Input
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder={
                          rule.id === 'archive' ? 'Client moved to BUSY from April' : 'Reason'
                        }
                        className="mt-1 h-9 text-xs"
                      />
                    </Field>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => run(rule.id)}>
                      {rule.id === 'reopen' ? (
                        <DoorOpen className="size-3.5" />
                      ) : rule.id === 'restore' ? (
                        <Plus className="size-3.5" />
                      ) : (
                        <Archive className="size-3.5" />
                      )}
                      {rule.label}
                      {rule.shortcut ? (
                        <span className="ml-1 font-mono text-[9px] opacity-70">{rule.shortcut}</span>
                      ) : null}
                    </Button>
                    <a
                      href="#/erp/audit"
                      className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground hover:text-foreground"
                    >
                      Read the trail
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </PaperBackground>
  );
}
