import { AlertTriangle, Cloud, CloudOff, RefreshCw, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { cn } from '@/lib/cn';
import { DRIVE_FOLDER_NAME } from '@/lib/driveBackup';
import type { DriveAuthStatus } from '@/lib/driveAuth';
import { formatDateTime } from '@/lib/date';
import type { DriveBackupPanelProps } from './types';

/**
 * The one Drive backup card, shared by a client's own Data & backup screen and the CA firm console.
 *
 * Two things are deliberate here. Every state of the Google permission is named in plain words, because an
 * automatic schedule that quietly stopped is worse than no schedule at all. And the copy never promises a
 * copy that was not made: the table shows what this browser actually wrote, including the failures and the
 * reason Google gave.
 */

const STATUS_TEXT: Record<DriveAuthStatus, { tone: 'success' | 'warning' | 'danger' | 'muted'; label: string }> = {
  on: { tone: 'success', label: 'Connected to Google Drive' },
  asking: { tone: 'warning', label: 'Waiting for the Google window' },
  again: { tone: 'warning', label: 'Google permission expired' },
  off: { tone: 'muted', label: 'Not connected to Google Drive' },
};

const CODE_TEXT: Record<string, string> = {
  auth: 'Google refused the permission',
  quota: 'Google is rate-limiting',
  offline: 'No internet from this machine',
  rejected: 'Google refused that file',
  invalid: 'Google did not name the file',
  local: 'This machine could not build the file',
};

const toneClasses: Record<'success' | 'warning' | 'danger' | 'muted', string> = {
  success: 'bg-brand-green',
  warning: 'bg-brand-amber',
  danger: 'bg-brand-red',
  muted: 'bg-muted-foreground/50',
};

export function DriveBackupPanel({
  backup,
  labelFor,
  allowed,
  deniedNote,
  heading = 'Google Drive backup',
  blurb,
}: DriveBackupPanelProps) {
  const status = STATUS_TEXT[backup.status];
  const written = backup.round ? backup.round.attempted - backup.round.failed : 0;

  if (!backup.configured) {
    return (
      <section className="rounded-sm border border-border bg-card">
        <div className="border-b border-border px-4 py-3">
          <h2 className="font-serif text-base">{heading}</h2>
        </div>
        <div className="flex items-start gap-2.5 px-4 py-3.5">
          <CloudOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">
            Drive backups are not switched on for this installation yet. CloudBills needs a Google
            client id before it can ask your Google account for permission.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-sm border border-border bg-card">
      <div className="border-b border-border px-4 py-3">
        <h2 className="font-serif text-base">{heading}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {blurb ??
            `CloudBills writes the workspace's JSON backup into the “${DRIVE_FOLDER_NAME}” folder of your own Google Drive.`}
        </p>
      </div>

      <div className="space-y-3.5 px-4 py-3.5">
        <div className="flex items-start gap-2.5">
          <span className={cn('mt-1 size-1.5 shrink-0 rounded-full', toneClasses[status.tone])} />
          <div className="min-w-0">
            <p className="text-sm font-medium">{status.label}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {backup.status === 'again'
                ? 'Google lets a permission run about an hour and cannot renew it on its own. One click here starts the next hour of copies.'
                : backup.status === 'asking'
                  ? 'Finish the sign-in in Google\'s window. Nothing is uploaded until it closes.'
                  : backup.status === 'on'
                    ? 'Backups leave this browser straight for your Drive. CloudBills\'s server never sees the Google key or the file.'
                    : 'Connecting opens Google\'s own window and asks for one permission: the files CloudBills creates.'}
            </p>
          </div>
        </div>

        {backup.googleMissing ? (
          <p className="flex items-start gap-2 rounded-sm border border-brand-amber/40 bg-brand-amber/10 px-3 py-2 text-xs leading-relaxed text-brand-amber">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            Google's sign-in service could not be reached from this machine. The copies stay queued and
            start again once it loads.
          </p>
        ) : null}

        {!allowed ? (
          <p className="flex items-start gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            {deniedNote}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {backup.status === 'on' ? (
            <Button
              size="sm"
              onClick={backup.backUpNow}
              disabled={!allowed || backup.busy}
              title={allowed ? undefined : deniedNote}
            >
              <RefreshCw className={cn('size-3.5', backup.busy && 'animate-spin')} />
              {backup.busy ? 'Copying…' : 'Back up now'}
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={backup.connect}
              disabled={!allowed || backup.status === 'asking'}
              title={allowed ? undefined : deniedNote}
            >
              <Cloud className="size-3.5" />
              {backup.status === 'again' ? 'Reconnect Google Drive' : 'Connect Google Drive'}
            </Button>
          )}
          {backup.status === 'on' ? (
            <Button variant="ghost" size="sm" onClick={backup.disconnect}>
              <Unlink className="size-3.5" />
              Disconnect
            </Button>
          ) : null}
        </div>

        <Switch
          checked={backup.auto}
          onCheckedChange={backup.setAuto}
          disabled={!allowed || backup.status !== 'on'}
          disabledReason={
            !allowed ? deniedNote : 'Connect Google Drive first, then the switch can start the schedule.'
          }
          label="Automatic copies while this window is open"
          description={`Each firm gets one file per day, rewritten the moment it changes. A firm that failed its last attempt is tried again on the next tick, and nothing is sent when every firm already has today's copy.`}
        />

        {backup.round ? (
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            {backup.round.attempted === 0
              ? 'Nothing due · every firm already has today\'s copy'
              : `${written} of ${backup.round.attempted} firms copied${backup.round.failed ? ` · ${backup.round.failed} failed` : ''}`}
            {backup.round.stopped === 'auth' ? ' · stopped: Google refused the permission' : ''}
            {backup.round.stopped === 'offline' ? ' · stopped: no internet' : ''}
          </p>
        ) : null}

        {backup.runs.length ? (
          <Table minWidth={420}>
            <THead>
              <tr>
                <Th>Firm</Th>
                <Th>Result</Th>
                <Th>When</Th>
              </tr>
            </THead>
            <tbody>
              {backup.runs.map((run) => (
                <Tr key={`${run.clientId}-${run.at}`}>
                  <Td className="text-sm">{labelFor(run.clientId)}</Td>
                  <Td className="text-xs">
                    {run.status === 'ok' ? (
                      <span className="text-brand-green">Copied</span>
                    ) : (
                      <span className="text-brand-red">{CODE_TEXT[run.code ?? ''] ?? 'Failed'}</span>
                    )}
                  </Td>
                  <Td mono className="whitespace-nowrap text-[11px]">
                    {formatDateTime(run.at)}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className="text-xs text-muted-foreground">
            No copy has been made from this browser yet.
          </p>
        )}
      </div>
    </section>
  );
}
