import { Copy, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import type { ReminderCandidate } from '@/types/admin';
import { formatShortDate } from '@/lib/date';
import { formatINR } from '@/lib/money';
import { copyToClipboard } from '@/services/adminService';

export function ReminderQueue({
  candidates,
  onSend,
}: {
  candidates: ReminderCandidate[];
  onSend: (candidate: ReminderCandidate) => void;
}) {
  const { toast } = useToast();

  return (
    <section className="rounded-sm border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div>
          <h3 className="font-serif text-base">Reminder queue</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Rules match today's due dates. Sends open WhatsApp with the message pre-filled.
          </p>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {candidates.length} due
        </span>
      </div>

      {candidates.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          No reminders due today. Adjust the offsets in Automation to widen the window.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {candidates.map((candidate) => (
            <li key={candidate.periodKey} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{candidate.client.businessName}</p>
                <p className="mt-0.5 truncate font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  {candidate.rule.label} · due {formatShortDate(candidate.dueDate)} · {formatINR(candidate.amount)} · +91 {candidate.client.mobile}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button size="sm" onClick={() => onSend(candidate)}>
                  <MessageCircle className="size-3.5" />
                  Send on WhatsApp
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    const ok = await copyToClipboard(candidate.message);
                    toast(ok ? 'Message copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
                  }}
                >
                  <Copy className="size-3.5" />
                  Copy
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
