import type { ISODate } from '@/types/admin';
import type {
  BankStatementLine,
  BrsMatch,
  ErpDataset,
  LedgerEntry,
} from '@/types/erp';
import { round2, toNumber } from './money';
import { isCalendarDate } from './date';
import { uid } from './id';

export interface BrsBookRow {
  entry: LedgerEntry;
  matchedLineId: string | null;
}

export interface BrsBankRow {
  line: BankStatementLine;
  matchedBookId: string | null;
}

export interface BrsSummary {
  bookBalance: number;
  bankBalance: number;
  matchedCount: number;
  matchedValue: number;
  unreconciledBook: { count: number; value: number };
  unreconciledBank: { count: number; value: number };
  difference: number;
}

function monthDay(date: ISODate): number {
  return Number(date.slice(0, 4)) * 372 + Number(date.slice(5, 7)) * 31 + Number(date.slice(8, 10));
}

function tokenize(narration: string): string[] {
  return narration
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !/^\d+$/.test(token));
}

function narrationOverlap(left: string, right: string): number {
  const a = new Set(tokenize(left));
  if (a.size === 0) return 0;
  let hits = 0;
  for (const token of tokenize(right)) {
    if (a.has(token)) hits += 1;
  }
  return hits / Math.max(a.size, 1);
}

export function bankBookEntries(dataset: ErpDataset): LedgerEntry[] {
  return dataset.ledgers
    .filter((entry) => entry.group === 'bank')
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date));
}

export function bankOpeningBalance(dataset: ErpDataset): number {
  return round2(
    dataset.accounts
      .filter((account) => account.group === 'bank')
      .reduce(
        (sum, account) =>
          sum + (account.openingType === 'dr' ? account.openingBalance : -account.openingBalance),
        0,
      ),
  );
}

export function bookRows(dataset: ErpDataset, matches: BrsMatch[]): BrsBookRow[] {
  const byBook = new Map(matches.map((match) => [match.bookEntryId, match.bankLineId]));
  return bankBookEntries(dataset).map((entry) => ({
    entry,
    matchedLineId: byBook.get(entry.id) ?? null,
  }));
}

export function bankRows(lines: BankStatementLine[], matches: BrsMatch[]): BrsBankRow[] {
  const byBank = new Map(matches.map((match) => [match.bankLineId, match.bookEntryId]));
  return lines.map((line) => ({
    line,
    matchedBookId: byBank.get(line.id) ?? null,
  }));
}

function lineNetAmount(line: BankStatementLine): number {
  return round2(line.credit - line.debit);
}

function entryNetAmount(entry: LedgerEntry): number {
  return round2(entry.debit - entry.credit);
}

export interface MatchCandidate {
  bookEntryId: string;
  bankLineId: string;
  score: number;
  reason: string;
}

export function matchCandidates(
  dataset: ErpDataset,
  lines: BankStatementLine[],
  matches: BrsMatch[],
): MatchCandidate[] {
  const takenBooks = new Set(matches.map((match) => match.bookEntryId));
  const takenBanks = new Set(matches.map((match) => match.bankLineId));
  const books = bankBookEntries(dataset).filter((entry) => !takenBooks.has(entry.id));
  const openLines = lines.filter((line) => !takenBanks.has(line.id));

  const candidates: MatchCandidate[] = [];
  for (const entry of books) {
    const bookAmount = entryNetAmount(entry);
    for (const line of openLines) {
      const bankAmount = lineNetAmount(line);
      if (bookAmount === 0 || bankAmount === 0 || bookAmount !== bankAmount) continue;
      const dayGap = Math.abs(monthDay(entry.date) - monthDay(line.date));
      if (dayGap > 7) continue;
      const overlap = narrationOverlap(entry.narration, line.narration);
      const score = overlap * 2 + (dayGap === 0 ? 1 : dayGap <= 2 ? 0.5 : 0);
      const reason =
        overlap > 0
          ? dayGap === 0
            ? 'Narration and amount match'
            : `Narration match · ${dayGap} day gap`
          : `Amount match · ${dayGap} day gap`;
      candidates.push({ bookEntryId: entry.id, bankLineId: line.id, score, reason });
    }
  }
  return candidates.sort((left, right) => right.score - left.score);
}

export function autoMatches(
  dataset: ErpDataset,
  lines: BankStatementLine[],
  matches: BrsMatch[],
): BrsMatch[] {
  const takenBooks = new Set(matches.map((match) => match.bookEntryId));
  const takenBanks = new Set(matches.map((match) => match.bankLineId));
  const result = [...matches];
  for (const candidate of matchCandidates(dataset, lines, matches)) {
    if (takenBooks.has(candidate.bookEntryId) || takenBanks.has(candidate.bankLineId)) continue;
    takenBooks.add(candidate.bookEntryId);
    takenBanks.add(candidate.bankLineId);
    result.push({ bookEntryId: candidate.bookEntryId, bankLineId: candidate.bankLineId });
  }
  return result;
}

export function brsSummary(
  dataset: ErpDataset,
  lines: BankStatementLine[],
  matches: BrsMatch[],
): BrsSummary {
  const rows = bookRows(dataset, matches);
  const bank = bankRows(lines, matches);
  const bookBalance = round2(
    bankOpeningBalance(dataset) +
      bankBookEntries(dataset).reduce((sum, entry) => sum + entryNetAmount(entry), 0),
  );
  const bankBalance = round2(lines.reduce((sum, line) => sum + lineNetAmount(line), 0));
  const matchedBooks = rows.filter((row) => row.matchedLineId);
  const openBooks = rows.filter((row) => !row.matchedLineId);
  const openLines = bank.filter((row) => !row.matchedBookId);

  return {
    bookBalance,
    bankBalance,
    matchedCount: matchedBooks.length,
    matchedValue: round2(
      matchedBooks.reduce((sum, row) => sum + Math.abs(entryNetAmount(row.entry)), 0),
    ),
    unreconciledBook: {
      count: openBooks.length,
      value: round2(
        openBooks.reduce((sum, row) => sum + Math.abs(entryNetAmount(row.entry)), 0),
      ),
    },
    unreconciledBank: {
      count: openLines.length,
      value: round2(
        openLines.reduce((sum, row) => sum + Math.abs(lineNetAmount(row.line)), 0),
      ),
    },
    difference: round2(bookBalance - bankBalance),
  };
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
};

function normalizeDate(value: string): ISODate | null {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return isCalendarDate(text) ? (text as ISODate) : null;
  }
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    const year = y.length === 2 ? `20${y}` : y;
    const iso = `${year}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    return isCalendarDate(iso) ? (iso as ISODate) : null;
  }
  const textual = text.match(/^(\d{1,2})[\s-]+([a-z]+)[\s-]+(\d{2,4})$/i);
  if (textual) {
    const [, d, monthName, y] = textual;
    const month = MONTHS[monthName.toLowerCase().slice(0, 4)] ?? MONTHS[monthName.toLowerCase().slice(0, 3)];
    const year = y.length === 2 ? `20${y}` : y;
    const iso = month ? `${year}-${month}-${d.padStart(2, '0')}` : '';
    if (iso && isCalendarDate(iso)) return iso as ISODate;
  }
  return null;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function cleanMoney(value: string): number {
  const text = value
    .replace(/[₹,\s]/g, '')
    .replace(/^(dr|cr)\.?/i, '')
    .replace(/(dr|cr)\.?$/i, '');
  return toNumber(text);
}

function money(value: string): number {
  return round2(Math.abs(cleanMoney(value)));
}

/** A Dr/Cr marker written into the amount cell or a type column. */
function moneyDirection(value: string): 'debit' | 'credit' | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (text === 'd' || text === 'w') return 'debit';
  if (text === 'c') return 'credit';
  if (/(^|[\s(])(dr|debit|withdrawal)\b/.test(text) || /dr\.?$/.test(text)) return 'debit';
  if (/(^|[\s(])(cr|credit|deposit)\b/.test(text) || /cr\.?$/.test(text)) return 'credit';
  return null;
}

/** Header cells are compared on whole words, so "Address" cannot pose as "Dr". */
function headerMatches(cell: string, name: string): boolean {
  if (!name) return false;
  if (name.length <= 2) {
    return cell.split(/[^a-z0-9]+/).includes(name);
  }
  return cell.includes(name);
}

/** A statement is the same document when its rows carry the same date, money and text. */
export function statementSignature(lines: BankStatementLine[]): string {
  return lines
    .map((line) => `${line.date}|${line.debit}|${line.credit}|${line.narration}|${line.ref}`)
    .join('\n');
}

export function sameStatement(left: BankStatementLine[], right: BankStatementLine[]): boolean {
  return statementSignature(left) === statementSignature(right);
}

export function parseBankCsv(text: string): BankStatementLine[] {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return [];

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const findColumn = (...names: string[]) =>
    header.findIndex((cell) => names.some((name) => headerMatches(cell, name)));

  let dateColumn = findColumn('date', 'txn date', 'value date');
  let narrationColumn = findColumn('narration', 'description', 'particulars', 'remarks');
  let debitColumn = findColumn('debit', 'withdrawal', 'dr', 'paid out');
  let creditColumn = findColumn('credit', 'deposit', 'cr', 'received');
  let refColumn = findColumn('ref', 'chq', 'cheque', 'cheque no', 'reference');
  const amountColumn = findColumn('amount');

  const looksLikeHeader = dateColumn >= 0 || amountColumn >= 0;
  const body = looksLikeHeader ? rows.slice(1) : rows;
  if (!looksLikeHeader) {
    dateColumn = 0;
    narrationColumn = 1;
    debitColumn = 2;
    creditColumn = 3;
    refColumn = 4;
  }

  const typeColumn = findColumn('type', 'dr/cr', 'direction');

  const lines: BankStatementLine[] = [];
  for (const row of body) {
    const date = normalizeDate(row[dateColumn] ?? '');
    if (!date) continue;
    const narration = (row[narrationColumn] ?? '').trim();
    let debit = 0;
    let credit = 0;
    if (amountColumn >= 0) {
      const raw = row[amountColumn] ?? '';
      const amount = money(raw);
      const cellDirection = moneyDirection(raw);
      const typeDirection = typeColumn >= 0 ? moneyDirection(row[typeColumn] ?? '') : null;
      if (cellDirection === 'debit') debit = amount;
      else if (cellDirection === 'credit') credit = amount;
      else if (typeDirection === 'debit') debit = amount;
      else if (typeDirection === 'credit') credit = amount;
      // No Dr/Cr marker: a signed amount is the bank convention — negative is money out.
      else if (cleanMoney(raw) < 0) debit = amount;
      else credit = amount;
    } else {
      debit = money(row[debitColumn] ?? '');
      credit = money(row[creditColumn] ?? '');
    }
    if (debit === 0 && credit === 0 && !narration) continue;
    lines.push({
      id: uid('bnk'),
      date,
      narration: narration || 'Bank entry',
      ref: (row[refColumn] ?? '').trim(),
      debit,
      credit,
    });
  }
  return lines;
}

export const BRS_CSV_TEMPLATE = `Date,Narration,Reference,Debit,Credit
2026-11-02,UPI Neemuch Textiles,UTR8831,,24500.00
2026-11-05,CHQ 000431 Anand Pharma,000431,8400.00,
2026-11-08,NEFT Deccan Hardware,NEFT7712,,5154.00
2026-11-12,BANK CHARGES Q3,CHRG021,118.00,
`;
