import { Building2, Info } from 'lucide-react';
import { useMemo } from 'react';
import { DriveBackupPanel } from '@/components/drive/DriveBackupPanel';
import { useDriveBackup } from '@/components/drive/useDriveBackup';
import { createBackup } from '@/lib/backup';
import { firmClients } from '@/lib/cafirm';
import { backupFileName } from '@/lib/driveBackup';
import { nowISO } from '@/lib/date';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor, planFor } from '@/state/selectors';
import type { CaFirm, ISODate } from '@/types/admin';

/**
 * One Drive round for a whole practice: every client firm on this account, copied to the signed-in
 * person's Google Drive.
 *
 * The rule that keeps this safe is the `held` filter. A backup file is built from the books this browser
 * actually holds, and a firm whose dataset has never been opened here would produce an empty one — which
 * the round would happily write over yesterday's real copy, because Drive files are replaced by name. So a
 * firm with nothing loaded stays out of the round and is named on the screen instead.
 */
export function FirmBackup({ firm, today }: { firm: CaFirm; today: ISODate }) {
  const state = useAppState();
  const clients = useMemo(() => firmClients(state.clients, firm.id), [state.clients, firm.id]);
  const held = clients.filter((client) => state.erpData[client.id]);
  const unloaded = clients.filter((client) => !state.erpData[client.id]);
  const nameById = new Map(clients.map((client) => [client.id, client.businessName]));

  const backup = useDriveBackup({
    clients: held,
    today,
    build: (client) => {
      const full = clients.find((one) => one.id === client.id);
      if (!full) throw new Error('firm left the practice mid-round');
      return {
        name: backupFileName(full, today),
        text: JSON.stringify(createBackup(full, planFor(state, full), datasetFor(state, full.id), nowISO()), null, 2),
      };
    },
  });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
      <DriveBackupPanel
        backup={backup}
        labelFor={(clientId) => nameById.get(clientId) ?? clientId}
        allowed
        deniedNote=""
        heading="Back up every client firm to Google Drive"
        blurb={`Each firm's JSON backup is written to the “CloudBills backups” folder of the Google account you connect here — one file per firm per day, rewritten in place.`}
      />

      <section className="rounded-sm border border-border bg-card">
        <div className="border-b border-border px-4 py-3">
          <h2 className="font-serif text-base">What this covers</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {clients.length === 0
              ? 'No client firms on this practice yet.'
              : `${held.length} of ${clients.length} client ${clients.length === 1 ? 'firm has' : 'firms have'} books on this machine.`}
          </p>
        </div>
        <div className="space-y-3 px-4 py-3.5">
          <p className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            A copy is the same JSON the firm's own Data &amp; backup screen downloads, so restoring it on
            another machine works without this console.
          </p>
          {unloaded.length ? (
            <div className="rounded-sm border border-border bg-muted/40 px-3 py-2.5">
              <p className="text-xs font-medium">Not copied from this machine</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                These firms have no books loaded here, and an empty file would replace a real copy. Open
                the firm once in the books and it joins the round.
              </p>
              <ul className="mt-2 space-y-1">
                {unloaded.slice(0, 8).map((client) => (
                  <li
                    key={client.id}
                    className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground"
                  >
                    <Building2 className="size-3 shrink-0" />
                    {client.businessName}
                  </li>
                ))}
                {unloaded.length > 8 ? (
                  <li className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                    +{unloaded.length - 8} more
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
