import { ArrowLeft } from 'lucide-react';
import { navigate } from '@/lib/route';
import { findClient } from '@/state/selectors';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

export function ImpersonationBanner() {
  const state = useAppState();
  const dispatch = useAppDispatch();

  const client = state.impersonation
    ? findClient(state, state.impersonation.clientId)
    : undefined;

  if (!client) return null;

  const firm =
    state.impersonation?.source === 'cafirm'
      ? state.caFirms.find((candidate) => candidate.id === state.impersonation?.caFirmId)
      : undefined;
  const fromFirm = state.impersonation?.source === 'cafirm';

  return (
    <div
      role="status"
      className="border-b border-brand-amber/50 bg-highlight px-4 py-2 lg:pl-[240px]"
    >
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-foreground/80">
            {fromFirm ? `CA firm access · ${firm?.name ?? 'CA firm'}` : 'Admin access'} ·{' '}
            {client.businessName} · DB{' '}
            <span className="normal-case tracking-normal">{client.credentials.dbName}</span>
          </p>
          {/* J-5 — the reason stays visible for the whole visit, not just while the dialog is open. */}
          {state.impersonation?.reason ? (
            <p
              title={state.impersonation.reason}
              className="mt-0.5 truncate text-[11px] text-foreground/70"
            >
              Reason · {state.impersonation.reason}
            </p>
          ) : (
            <p className="mt-0.5 text-[11px] text-brand-red">
              No reason code recorded for this visit.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'impersonate/stop' });
            navigate(
              fromFirm
                ? { area: 'firm', firmTab: 'clients' }
                : { area: 'admin', adminTab: 'clients' },
            );
          }}
          className="inline-flex items-center gap-1.5 rounded-sm border border-foreground/20 px-2 py-1 text-[11px] font-medium transition-colors hover:bg-foreground/5"
        >
          <ArrowLeft className="size-3" />
          {fromFirm ? 'Back to CA firm' : 'Exit to admin'}
        </button>
      </div>
    </div>
  );
}
