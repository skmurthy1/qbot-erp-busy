import { KeyRound, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { roleLabel } from '@/lib/security';
import { operatorLock, operatorSession, type OperatorSessionPayload } from '@/services/operators';
import type { OperatorRole } from '@/types/erp';

/**
 * Phase 1 — the server-side half of "who is working". It shows an unlock that
 * arrived through Alt+O and offers an explicit lock; it never gates a screen.
 */
export function OperatorServerSession({ clientId }: { clientId: string }) {
  const { toast } = useToast();
  const [payload, setPayload] = useState<OperatorSessionPayload | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void operatorSession().then((result) => {
      if (live && result.ok && result.data) setPayload(result.data);
    });
    return () => { live = false; };
  }, [clientId]);

  if (!payload) return null;
  const operator = payload.operator;

  const lock = async () => {
    setBusy(true);
    const result = await operatorLock();
    setBusy(false);
    if (result.ok) {
      setPayload((current) => (current ? { ...current, operator: null, state: 'invalid' } : current));
      toast('Server operator session locked');
    } else {
      toast('Could not lock the server session — the books are unchanged', 'error');
    }
  };

  return (
    <section className="flex flex-wrap items-center gap-2 rounded-sm border border-border bg-card px-4 py-2 text-xs text-muted-foreground">
      <KeyRound className="size-3.5 shrink-0" />
      {operator ? (
        <span>
          Server session: <strong className="text-foreground">{operator.name || operator.loginId}</strong>
          {' · '}{roleLabel(operator.role as OperatorRole)} · unlocks one company
        </span>
      ) : (
        <span>
          No server operator session. Writes are recorded against the company login; enforcement is
          {' '}{payload.enforcement ? 'on' : 'off'}.
        </span>
      )}
      {payload.pinChangeRequired ? (
        <span className="text-brand-amber">This PIN is still the default — change it in Operators.</span>
      ) : null}
      {operator ? (
        <Button size="sm" variant="secondary" className="ml-auto" disabled={busy} onClick={lock}>
          <Lock className="size-3.5" />
          Lock session
        </Button>
      ) : null}
    </section>
  );
}
