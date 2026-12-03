/** "1 voucher" / "2 vouchers" — counts are read by people, not parsed. */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
