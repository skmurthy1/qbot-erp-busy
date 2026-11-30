import { Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Select } from '@/components/ui/Select';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import type { TenantClient } from '@/types/admin';
import { navigate } from '@/lib/route';
import { useAppDispatch } from '@/state/AppStateProvider';

/**
 * J-5 — acting as a client is a surveillance event, so it asks for a reason before it happens.
 *
 * The console used to open a client's books from five different buttons, each writing an
 * impersonation record with no reason on it. A row that reads "Admin access · Kiran Textiles" eight
 * months later answers nothing: who asked, and why. Every entry point now goes through this sheet,
 * the chosen code is written into the client's own audit trail by the reducer for both the admin and
 * the CA-firm source, and the banner at the top of the workspace keeps showing it for as long as the
 * session lasts.
 */
export const ACT_AS_REASONS = [
  { code: 'SUPPORT', label: 'Support ticket — troubleshooting a reported problem' },
  { code: 'REQUEST', label: 'Client request — the owner asked us to look' },
  { code: 'AUDIT', label: 'Statutory check — audit, GST or MCA verification' },
  { code: 'REPAIR', label: 'Data repair — fixing posting or master data' },
  { code: 'ONBOARD', label: 'Onboarding — walking the client through setup' },
] as const;

interface ActAsDialogProps {
  client: TenantClient | null;
  /** Where the visit came from. The audit row names the actor differently for each. */
  source?: 'admin' | 'cafirm';
  caFirmId?: string;
  actorName?: string;
  onClose: () => void;
}

export function ActAsDialog({
  client,
  source = 'admin',
  caFirmId,
  actorName,
  onClose,
}: ActAsDialogProps) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    setCode('');
    setNote('');
  }, [client?.id]);

  const chosen = ACT_AS_REASONS.find((reason) => reason.code === code);

  const openBooks = () => {
    if (!client || !chosen) return;
    const reason = `${chosen.code} · ${chosen.label}${note.trim() ? ` — ${note.trim()}` : ''}`;
    dispatch({
      type: 'impersonate/start',
      clientId: client.id,
      startedAt: new Date().toISOString(),
      source,
      caFirmId,
      reason,
      actorName,
    });
    toast(`Acting as ${client.businessName} · ${chosen.code}`, 'success');
    onClose();
    navigate({ area: 'erp', erpScreen: 'dashboard' });
  };

  return (
    <Dialog
      open={Boolean(client)}
      onClose={onClose}
      title="Open a client's books"
      description={
        client
          ? `${client.businessName} · the reason you pick is written into the client's audit trail and stays on screen while you are inside.`
          : undefined
      }
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={openBooks} disabled={!chosen}>
            <Eye className="size-3.5" />
            Open books
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Reason code" htmlFor="act-as-reason">
          <Select
            id="act-as-reason"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-label="Reason for opening the client's books"
          >
            <option value="" disabled>
              Choose a reason…
            </option>
            {ACT_AS_REASONS.map((reason) => (
              <option key={reason.code} value={reason.code}>
                {reason.code} · {reason.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Note (optional)"
          htmlFor="act-as-note"
          hint="A ticket number or one line the client will read next to the entry."
        >
          <Input
            id="act-as-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={120}
            placeholder="e.g. TKT-2418"
          />
        </Field>
        <p className="rounded-sm border border-border bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          Everything you post while acting as this client is stamped with your name and this code.
          The client owns that audit trail and can read it.
        </p>
      </div>
    </Dialog>
  );
}
