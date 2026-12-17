import type { ErpScreen } from './route';

/**
 * A voucher hands the operator to the full Account / Item master through this key, so the
 * master can hand them back to the voucher once the record is saved. `pickName` / `pickId`
 * are filled in by the master at save time — that is the signal the return trip is real,
 * not just a master screen somebody opened in passing.
 */
export const MASTER_HANDOFF_KEY = 'nexora.master.handoff';

export interface MasterHandoff {
  /** The screen the operator came from and should land back on. */
  screen: ErpScreen;
  kind: 'account' | 'item';
  /** The voucher line an item was created from, so the item can land on it. */
  lineId?: string;
  side?: 'line' | 'consumption';
  pickName?: string;
  pickId?: string;
}

export function stageMasterHandoff(target: Omit<MasterHandoff, 'pickName' | 'pickId'>): void {
  try {
    window.sessionStorage.setItem(MASTER_HANDOFF_KEY, JSON.stringify(target));
  } catch {
    // Storage disabled: the master still opens, only the return trip is lost.
  }
}

export function peekMasterHandoff(): MasterHandoff | null {
  try {
    const stored = window.sessionStorage.getItem(MASTER_HANDOFF_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<MasterHandoff>;
    if (!parsed.screen) return null;
    if (parsed.kind !== 'account' && parsed.kind !== 'item') return null;
    return parsed as MasterHandoff;
  } catch {
    return null;
  }
}

/** The master saved: record what the voucher should pick up on the way back. */
export function settleMasterHandoff(
  handoff: MasterHandoff,
  pick: { id: string; name: string },
): void {
  try {
    window.sessionStorage.setItem(
      MASTER_HANDOFF_KEY,
      JSON.stringify({ ...handoff, pickId: pick.id, pickName: pick.name }),
    );
  } catch {
    // Storage disabled: the save itself stands; only the pick-up hint is lost.
  }
}

export function takeMasterHandoff(): MasterHandoff | null {
  const handoff = peekMasterHandoff();
  clearMasterHandoff();
  return handoff;
}

export function clearMasterHandoff(): void {
  try {
    window.sessionStorage.removeItem(MASTER_HANDOFF_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
