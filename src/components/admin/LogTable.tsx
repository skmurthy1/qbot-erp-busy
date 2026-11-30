import { ExternalLink } from 'lucide-react';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import type { ReminderLogEntry } from '@/types/admin';
import { formatDateTime } from '@/lib/date';

export function LogTable({ logs }: { logs: ReminderLogEntry[] }) {
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-serif text-base">Dispatch log</h3>
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          Last {Math.min(logs.length, 250)} sends · deduped by client + rule + due date
        </p>
      </div>

      {logs.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-4 py-6 text-sm text-muted-foreground">
          No reminders sent yet. Dispatch one from the queue to start the log.
        </div>
      ) : (
        <Table minWidth={840}>
          <THead>
            <tr>
              <Th>Sent</Th>
              <Th>Client</Th>
              <Th>Rule</Th>
              <Th>Phone</Th>
              <Th>Message</Th>
              <Th align="right">Link</Th>
            </tr>
          </THead>
          <tbody>
            {logs.map((entry) => (
              <Tr key={entry.id}>
                <Td mono>{formatDateTime(entry.sentAt)}</Td>
                <Td>{entry.clientName}</Td>
                <Td mono>{entry.ruleLabel}</Td>
                <Td mono>+{entry.phone}</Td>
                <Td className="max-w-[22rem]">
                  <p className="truncate text-xs text-muted-foreground" title={entry.message}>
                    {entry.message}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-[9px] text-muted-foreground/70">
                    {entry.periodKey}
                  </p>
                </Td>
                <Td align="right">
                  <a
                    href={entry.waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    wa.me
                    <ExternalLink className="size-3" />
                  </a>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
