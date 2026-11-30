import type { ErpDataset, Voucher } from '@/types/erp';

/**
 * P-105 — the conduct summary of a period.
 *
 * Tally's audit confirmation asks one question that a plain change log cannot: not "what changed"
 * but "who keeps changing things". A firm with four operators and a clean book has a different
 * control problem from one where a single user has altered 40 vouchers, deleted two and approved
 * their own submissions. The rows below are built from the history already stamped on every
 * voucher plus the change log, so the summary cannot drift from the trail — and the flags name
 * the specific thing a CA would ask about, rather than printing a score nobody can defend.
 *
 * The score is deliberately a band, not a number to manage. An operator who alters a lot because
 * they type a lot of drafts is not a risk; the same person approving their own entries is.
 */

export type ConductBand = 'clean' | 'watch' | 'review';

export interface ConductRow {
  actor: string;
  /** Entries the person wrote or had written for them in the window. */
  entries: number;
  alterations: number;
  /** Queue moves — a state change, deliberately not counted as an alteration. */
  submissions: number;
  deletions: number;
  unpostings: number;
  reposts: number;
  /** Decisions given, in each direction. */
  approvalsGiven: number;
  rejectionsGiven: number;
  /** Entries this person put into the queue themselves. */
  requestsRaised: number;
  /** Approvals where the raiser and the decider are the same name (§17.3). */
  selfApprovals: number;
  masterChanges: number;
  complianceActions: number;
  configChanges: number;
  /** Alterations whose record carries a stated reason. */
  reasonsRecorded: number;
  /** Changes made with no reason on file — the gap an auditor writes up. */
  reasonGaps: number;
  /** Work logged between 22:00 and 06:00, which is a review trigger, not an accusation. */
  afterHours: number;
  netChanges: number;
  alterationShare: number;
  firstAt?: string;
  lastAt?: string;
  activeDays: number;
  flags: string[];
  score: number;
  band: ConductBand;
}

const MASTER_PATTERNS = [
  'Ledger created',
  'Stock item created',
  'Unit ',
  'Attribute ',
  'Cost centre ',
  'Budget ',
  'Asset ',
  'Employee ',
  'Attendance ',
  'Operator ',
  'Client user ',
  'Masters copied',
  'Default entries',
  'Print template',
  'Interest scheme',
  'Currency enabled',
  'Standard rate published',
];
const COMPLIANCE_PATTERNS = [
  'Return filed',
  'e-Invoice',
  'E-invoice',
  'Consolidated e-way bill',
  'e-Way bill',
  'TDS challan',
  'GSTR-2B statement',
  'Salary run',
  'Depreciation posted',
];
const CONFIG_PATTERNS = [
  'Configuration changed',
  'Company features changed',
  'Period lock changed',
  'Period changed',
  'Data imported',
  'Tally data imported',
  'Books restored',
];

function matches(action: string, patterns: string[]): boolean {
  return patterns.some((pattern) => action.startsWith(pattern) || action.includes(pattern));
}

/** The day part of an ISO timestamp, without dragging the whole date library in. */
function dayOf(at: string): string {
  return (at ?? '').slice(0, 10);
}

function hourOf(at: string): number {
  const hour = Number.parseInt((at ?? '').slice(11, 13), 10);
  return Number.isFinite(hour) ? hour : -1;
}

function inWindow(at: string, from: string, to: string): boolean {
  const day = dayOf(at);
  if (!day) return false;
  return day >= from && day <= to;
}

/**
 * Whether a recorded change explains itself. A deletion writes its reason into the history line,
 * and the reducer's own sentinel for "nobody said why" is `No reason recorded`, so the summary
 * reads the same marker the trail was written with instead of guessing.
 */
function hasReason(detail: string | undefined, action: string): boolean {
  const text = (detail ?? '').toLowerCase();
  if (action === 'deleted') return text.includes('·') && !text.includes('no reason recorded');
  if (action === 'rejected') return !text.includes('needs the reason');
  if (action === 'altered') return text.includes('reason:');
  return true;
}

/**
 * Rows are keyed on the lowercased name. The voucher history is stamped by whatever the entry
 * screen passed as the actor and the change log by the operator record, and the two are not always
 * spelled identically — one row per human is the entire point of a conduct summary, so a name that
 * differs only in case must not split into two people who each look blameless.
 */
function rowKey(actor: string): string {
  return (actor ?? '').trim().toLowerCase() || 'unattributed';
}

function displayName(actor: string): string {
  return (actor ?? '').trim() || 'Unattributed';
}

function ensureRow(rows: Map<string, ConductRow>, actor: string): ConductRow {
  const key = rowKey(actor);
  const existing = rows.get(key);
  if (existing) return existing;
  const created = blank(displayName(actor));
  rows.set(key, created);
  return created;
}

function blank(actor: string): ConductRow {
  return {
    actor,
    entries: 0,
    alterations: 0,
    submissions: 0,
    deletions: 0,
    unpostings: 0,
    reposts: 0,
    approvalsGiven: 0,
    rejectionsGiven: 0,
    requestsRaised: 0,
    selfApprovals: 0,
    masterChanges: 0,
    complianceActions: 0,
    configChanges: 0,
    reasonsRecorded: 0,
    reasonGaps: 0,
    afterHours: 0,
    netChanges: 0,
    alterationShare: 0,
    firstAt: undefined,
    lastAt: undefined,
    activeDays: 0,
    flags: [],
    score: 100,
    band: 'clean',
  };
}

function track(row: ConductRow, at: string) {
  if (!row.firstAt || at < row.firstAt) row.firstAt = at;
  if (!row.lastAt || at > row.lastAt) row.lastAt = at;
  const hour = hourOf(at);
  if (hour >= 22 || (hour >= 0 && hour < 6)) row.afterHours += 1;
}

/**
 * Every voucher the person touched in the window counts as work they did, even when the change
 * was made to somebody else's entry — that is the case a firm most wants to see.
 */
function readVouchers(vouchers: Voucher[], from: string, to: string): Map<string, ConductRow> {
  const rows = new Map<string, ConductRow>();
  const row = (actor: string) => ensureRow(rows, actor);

  for (const voucher of vouchers ?? []) {
    const history = voucher.history ?? [];
    for (const step of history) {
      if (!inWindow(step.at, from, to)) continue;
      const target = row(step.by);
      switch (step.action) {
        case 'created':
          target.entries += 1;
          break;
        case 'altered':
          target.alterations += 1;
          break;
        case 'submitted':
          target.submissions += 1;
          break;
        case 'deleted':
          target.deletions += 1;
          break;
        case 'unposted':
          target.unpostings += 1;
          break;
        case 'reposted':
          target.reposts += 1;
          break;
        case 'approved':
          target.approvalsGiven += 1;
          break;
        case 'rejected':
          target.rejectionsGiven += 1;
          break;
      }
      if (['altered', 'deleted', 'rejected'].includes(step.action)) {
        if (hasReason(step.detail, step.action)) target.reasonsRecorded += 1;
        else target.reasonGaps += 1;
      }
      track(target, step.at);
    }

    const approval = voucher.approval;
    if (approval && inWindow(approval.requestedAt, from, to)) {
      const raiser = row(approval.requestedBy);
      raiser.requestsRaised += 1;
      track(raiser, approval.requestedAt);
      if (
        approval.decidedAt &&
        approval.decidedBy &&
        inWindow(approval.decidedAt, from, to) &&
        (approval.decidedBy ?? '').trim().toLowerCase() ===
          (approval.requestedBy ?? '').trim().toLowerCase()
      ) {
        row(approval.decidedBy).selfApprovals += 1;
      }
    }
  }
  return rows;
}

/**
 * The change log carries the work that never touches a voucher: masters, compliance runs and the
 * switches. Its `Voucher …` lines are the same events the history stamps already hold, so they are
 * skipped here rather than counted twice.
 */
function mergeAudit(rows: Map<string, ConductRow>, dataset: ErpDataset, from: string, to: string) {
  for (const entry of dataset.audit ?? []) {
    if (!inWindow(entry.at, from, to)) continue;
    if (entry.action.startsWith('Voucher ')) continue;
    const target = ensureRow(rows, entry.actor);
    if (matches(entry.action, MASTER_PATTERNS)) target.masterChanges += 1;
    else if (matches(entry.action, COMPLIANCE_PATTERNS)) target.complianceActions += 1;
    else if (matches(entry.action, CONFIG_PATTERNS)) target.configChanges += 1;
    track(target, entry.at);
  }
}

/**
 * The flags a reviewer acts on. Each one names the observation and the rule it breaks, because a
 * summary that says "risk: high" without a sentence behind it gets argued with and then ignored.
 */
function flagRow(row: ConductRow): string[] {
  const flags: string[] = [];
  if (row.selfApprovals > 0) {
    flags.push(
      `Approved ${row.selfApprovals} of their own submissions — maker and checker on the same entry (§17.3)`,
    );
  }
  if (row.reasonGaps > 0) {
    flags.push(`${row.reasonGaps} change${row.reasonGaps === 1 ? '' : 's'} with no reason on file (UI-353)`);
  }
  if (row.deletions > 0 && row.deletions >= Math.max(2, row.entries * 0.2)) {
    flags.push(`Deleted ${row.deletions} of ${row.entries || row.deletions} entries — a void usually explains it better (SPEC-123)`);
  }
  if (row.alterationShare > 25 && row.alterations >= 3) {
    flags.push(`${row.alterationShare}% of their work was re-opened afterwards — check what is being typed under pressure`);
  }
  if (row.unpostings > 0 && row.unpostings === row.reposts && row.unpostings >= 2) {
    flags.push(`${row.unpostings} entries taken out of the books and put back — look for a period-end habit`);
  }
  if (row.afterHours > 0) {
    flags.push(`${row.afterHours} actions logged outside working hours (22:00–06:00)`);
  }
  if (row.configChanges >= 3) {
    flags.push(`${row.configChanges} configuration or period changes — who moved the switches?`);
  }
  return flags;
}

function scoreRow(row: ConductRow): { score: number; band: ConductBand } {
  let score = 100;
  score -= Math.min(25, row.selfApprovals * 15);
  score -= Math.min(20, row.reasonGaps * 8);
  score -= row.alterationShare > 25 ? 12 : row.alterationShare > 12 ? 6 : 0;
  score -= Math.min(12, Math.max(0, row.deletions - 1) * 4);
  score -= row.afterHours > 5 ? 6 : row.afterHours > 0 ? 3 : 0;
  score -= Math.min(10, Math.max(0, row.unpostings - 1) * 3);
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score: clamped,
    band: row.flags.length ? (clamped < 70 ? 'review' : 'watch') : 'clean',
  };
}

/**
 * One row per person who did anything in the window, worst first. An operator with nothing but
 * clean entries still appears — a period where only one of four users touched the books is itself
 * the information.
 */
export function conductSummary(
  dataset: ErpDataset,
  window: { from: string; to: string },
): ConductRow[] {
  const rows = readVouchers(dataset.vouchers, window.from, window.to);
  mergeAudit(rows, dataset, window.from, window.to);
  const out = [...rows.values()].map((row) => {
    row.netChanges = row.alterations + row.deletions + row.unpostings;
    const base = row.entries + row.netChanges;
    row.alterationShare = base > 0 ? Math.round(((row.alterations + row.deletions) / base) * 100) : 0;
    if (row.firstAt && row.lastAt) {
      const a = Date.parse(`${dayOf(row.firstAt)}T00:00:00Z`);
      const b = Date.parse(`${dayOf(row.lastAt)}T00:00:00Z`);
      row.activeDays = Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86_400_000) + 1 : 1;
    }
    row.flags = flagRow(row);
    const scored = scoreRow(row);
    row.score = scored.score;
    row.band = scored.band;
    return row;
  });
  return out.sort(
    (left, right) =>
      right.netChanges - left.netChanges ||
      right.selfApprovals - left.selfApprovals ||
      left.actor.localeCompare(right.actor),
  );
}

export interface ConductTotals {
  actors: number;
  entries: number;
  alterations: number;
  submissions: number;
  deletions: number;
  unpostings: number;
  approvalsGiven: number;
  rejectionsGiven: number;
  selfApprovals: number;
  reasonGaps: number;
  flagged: number;
  netChangeShare: number;
  band: ConductBand;
}

/** The header line: a period read in one glance before anyone opens a row. */
export function conductTotals(rows: ConductRow[]): ConductTotals {
  const sum = (pick: (row: ConductRow) => number) => rows.reduce((acc, row) => acc + pick(row), 0);
  const entries = sum((row) => row.entries);
  const alterations = sum((row) => row.alterations);
  const deletions = sum((row) => row.deletions);
  const unpostings = sum((row) => row.unpostings);
  const written = entries + alterations + deletions + unpostings;
  const flagged = rows.filter((row) => row.flags.length).length;
  const selfApprovals = sum((row) => row.selfApprovals);
  const reasonGaps = sum((row) => row.reasonGaps);
  return {
    actors: rows.length,
    entries,
    alterations,
    submissions: sum((row) => row.submissions),
    deletions,
    unpostings,
    approvalsGiven: sum((row) => row.approvalsGiven),
    rejectionsGiven: sum((row) => row.rejectionsGiven),
    selfApprovals,
    reasonGaps,
    flagged,
    netChangeShare: written > 0 ? Math.round(((alterations + deletions + unpostings) / written) * 100) : 0,
    // The header band follows the rows underneath it rather than the count of them: one person with
    // an unexplained edit is a look, and a self-approval or a row that is itself past the line is a
    // review. Otherwise a period with one minor gap would read as loudly as one with five.
    band:
      selfApprovals > 0 || flagged > 1 || rows.some((row) => row.band === 'review')
        ? 'review'
        : flagged
          ? 'watch'
          : 'clean',
  };
}

export function conductBandLabel(band: ConductBand): string {
  return band === 'review'
    ? 'Needs a review'
    : band === 'watch'
      ? 'Worth a look'
      : 'Nothing to raise';
}

/** The sentence a CA writes into the audit note when the period is handed over. */
export function conductFinding(row: ConductRow): string {
  if (!row.flags.length) {
    return `${row.actor}: ${row.entries} entries${row.approvalsGiven ? `, ${row.approvalsGiven} approvals given` : ''} — no changes to explain.`;
  }
  return `${row.actor}: ${row.flags[0]}${row.flags.length > 1 ? ` (+${row.flags.length - 1} more)` : ''}`;
}
