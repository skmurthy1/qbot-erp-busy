import type { DriveAuthStatus } from '@/lib/driveAuth';
import type { BackupRoundResult } from '@/lib/driveBackupRun';
import type { DriveRun } from '@/lib/driveBackupLog';

/**
 * The shape `useDriveBackup` hands a screen, stated apart so both backup panels take the same thing and
 * neither depends on the hook's generics.
 */
export interface DriveBackupView {
  configured: boolean;
  googleMissing: boolean;
  status: DriveAuthStatus;
  auto: boolean;
  busy: boolean;
  round: BackupRoundResult | null;
  runs: Array<DriveRun & { clientId: string }>;
  connect: () => void;
  disconnect: () => void;
  backUpNow: () => void;
  setAuto: (on: boolean) => void;
}

export interface DriveBackupPanelProps {
  backup: DriveBackupView;
  /** Firm names for the log table, since a client login shows one row and a CA console shows thirty. */
  labelFor: (clientId: string) => string;
  allowed: boolean;
  deniedNote: string;
  heading?: string;
  blurb?: string;
}
