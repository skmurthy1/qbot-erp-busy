import { useCallback, useEffect, useRef, useState } from 'react';
import { DRIVE_CLIENT_ID } from '@/lib/features';
import { createDriveAuth, type DriveAuth, type DriveAuthStatus } from '@/lib/driveAuth';
import { browserDom, loadGis } from '@/lib/driveGis';
import type { DriveIO } from '@/lib/driveBackup';
import { runBackupRound, type BackupRoundResult } from '@/lib/driveBackupRun';
import { latestRuns, type DriveLog } from '@/lib/driveBackupLog';
import { loadLog, loadSettings, saveLog, saveSettings } from '@/lib/driveStore';
import type { ISODate } from '@/types/admin';

/**
 * Glue between the four pure backup modules and a React screen.
 *
 * It owns nothing except references: Google's token client (memory only), this browser's two storage
 * notes, and one timer. The timer is what makes the feature automatic rather than manual — every minute an
 * open window asks whether any firm still needs today's copy, and if the answer is no, nothing is sent at
 * all. Google's grant expires about hourly without a refresh token, so the screens need the `again`
 * status to offer the one click that brings it back.
 */

/** How often an open window looks for firms that still need today's copy. */
const CHECK_MS = 60_000;

const driveIo: DriveIO = { fetch: (input, init) => fetch(input, init) };

export interface DriveBackupInput<T extends { id: string }> {
  clients: T[];
  today: ISODate;
  build: (client: T) => { name: string; text: string };
}

export function useDriveBackup<T extends { id: string }>(input: DriveBackupInput<T>) {
  const [auto, setAutoState] = useState(() => loadSettings(window.localStorage).auto);
  const [log, setLog] = useState<DriveLog>(() => loadLog(window.localStorage));
  const [status, setStatus] = useState<DriveAuthStatus>('off');
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState<BackupRoundResult | null>(null);
  const [googleMissing, setGoogleMissing] = useState(false);

  const authRef = useRef<DriveAuth | null>(null);
  const inputRef = useRef(input);
  const logRef = useRef(log);
  const autoRef = useRef(auto);
  const runningRef = useRef(false);
  const runRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    inputRef.current = input;
  });
  useEffect(() => {
    logRef.current = log;
  }, [log]);
  useEffect(() => {
    autoRef.current = auto;
  }, [auto]);

  const runRound = useCallback(async () => {
    const auth = authRef.current;
    if (!auth || runningRef.current) return;
    if (!auth.token()) {
      setStatus(auth.status());
      return;
    }
    runningRef.current = true;
    setBusy(true);
    const source = inputRef.current;
    const result = await runBackupRound<T>({
      clients: source.clients,
      today: source.today,
      now: () => new Date(),
      log: logRef.current,
      io: driveIo,
      getToken: async () => auth.token(),
      build: source.build,
    });
    setLog(result.log);
    void saveLog(window.localStorage, result.log);
    setRound(result);
    setStatus(auth.status());
    runningRef.current = false;
    setBusy(false);
  }, []);

  useEffect(() => {
    runRef.current = runRound;
  }, [runRound]);

  // Google's library, then the silent attempt: a machine that granted the scope before gets straight back
  // to backing up without the operator pressing anything.
  useEffect(() => {
    if (!DRIVE_CLIENT_ID) return;
    let cancelled = false;
    void loadGis(browserDom()).then((gis) => {
      if (cancelled) return;
      if (!gis) {
        setGoogleMissing(true);
        return;
      }
      const auth = createDriveAuth({ clientId: DRIVE_CLIENT_ID, gis, onChange: setStatus });
      authRef.current = auth;
      auth.restore();
    });
    return () => {
      cancelled = true;
      authRef.current = null;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      const auth = authRef.current;
      if (!auth) return;
      const next = auth.status();
      setStatus(next);
      if (next === 'on' && autoRef.current) void runRef.current();
    }, CHECK_MS);
    return () => window.clearInterval(id);
  }, []);

  // The click that brings a grant back should also finish what the schedule was trying to do.
  useEffect(() => {
    if (status === 'on' && autoRef.current) void runRef.current();
  }, [status]);

  return {
    configured: DRIVE_CLIENT_ID.length > 0,
    googleMissing,
    status,
    auto,
    busy,
    round,
    runs: latestRuns(log, 8),
    connect: () => authRef.current?.connect(),
    disconnect: () => {
      authRef.current?.disconnect();
      setRound(null);
    },
    backUpNow: () => void runRef.current(),
    setAuto: (on: boolean) => {
      setAutoState(on);
      autoRef.current = on;
      void saveSettings(window.localStorage, { auto: on });
      if (on) void runRef.current();
    },
  };
}
