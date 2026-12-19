/**
 * Where the Drive backup keeps its own two notes: the automatic switch, and what the last rounds did.
 *
 * Both live in keys of their own rather than inside `nexora.state.v1`, because that document is PUT to our
 * server on every save. Which firms a practice chooses to copy into its personal Google account, and the
 * names of the files already sitting there, are not ours to hold.
 *
 * Writes report failure instead of throwing. A browser in private mode still gets its backup; it simply
 * forgets the switch when the tab closes, which is the honest trade for keeping nothing on our side.
 */
import { parseLog, type DriveLog } from '@/lib/driveBackupLog';

export const DRIVE_SETTINGS_KEY = 'cloudbills.drive.settings.v1';
export const DRIVE_LOG_KEY = 'cloudbills.drive.log.v1';

export interface DriveStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface DriveSettings {
  auto: boolean;
}

export const defaultSettings: DriveSettings = { auto: false };

export function loadSettings(store: DriveStorage): DriveSettings {
  let raw: string | null;
  try {
    raw = store.getItem(DRIVE_SETTINGS_KEY);
  } catch {
    return defaultSettings;
  }
  if (!raw) return defaultSettings;
  try {
    const parsed = JSON.parse(raw) as { auto?: unknown };
    return { auto: parsed?.auto === true };
  } catch {
    return defaultSettings;
  }
}

export function saveSettings(store: DriveStorage, settings: DriveSettings): boolean {
  try {
    store.setItem(DRIVE_SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function loadLog(store: DriveStorage): DriveLog {
  try {
    return parseLog(store.getItem(DRIVE_LOG_KEY));
  } catch {
    return {};
  }
}

export function saveLog(store: DriveStorage, log: DriveLog): boolean {
  try {
    store.setItem(DRIVE_LOG_KEY, JSON.stringify(log));
    return true;
  } catch {
    return false;
  }
}
