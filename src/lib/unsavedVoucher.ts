/**
 * One flag for "the voucher form on screen has edits that are not saved yet".
 *
 * The form writes it; the shell reads it when the operator picks another company.
 * It is deliberately module state rather than a context: the only writer is
 * VoucherEntry and the only reader is the company switch, and both must agree even
 * though they sit on opposite sides of the screen tree.
 */
let unsaved = false;

export function setVoucherUnsaved(next: boolean): void {
  unsaved = next;
}

export function voucherHasUnsavedChanges(): boolean {
  return unsaved;
}
