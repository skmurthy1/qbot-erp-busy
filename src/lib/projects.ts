import type { ISODate, ISODateTime } from '@/types/admin';
import type {
  ErpDataset,
  Project,
  ProjectStatus,
  ProjectTask,
  Voucher,
  VoucherLine,
} from '@/types/erp';
import { round2 } from './money';

/**
 * P-036 — projects and tasks with their own budget and profitability.
 *
 * A project is an attribute of a posting, like a cost centre: nothing on the project row is a
 * figure of its own except the plan (`budgetRevenue` / `budgetCost`). Revenue and cost are read
 * off the posted vouchers whose `projectId` names the project, so the profit on the screen is
 * the profit in the ledger, and a project with no postings honestly shows zero.
 */

export const PROJECT_STATUSES = [
  { id: 'open', label: 'Open' },
  { id: 'on-hold', label: 'On hold' },
  { id: 'closed', label: 'Closed' },
] as const;

export type ProjectStatusId = (typeof PROJECT_STATUSES)[number]['id'];

const STATUS_IDS = PROJECT_STATUSES.map((entry) => entry.id) as ProjectStatus[];

function statusOf(raw: unknown): ProjectStatus {
  return STATUS_IDS.includes(raw as ProjectStatus) ? (raw as ProjectStatus) : 'open';
}

/** Trim everything the operator types and give a task without an id a stable one. */
export function normalizeProject(raw: Project): Project {
  const id = String(raw.id ?? '').trim();
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  return {
    id,
    name: String(raw.name ?? '').trim(),
    ...(raw.customerName?.trim() ? { customerName: raw.customerName.trim() } : {}),
    ...(raw.manager?.trim() ? { manager: raw.manager.trim() } : {}),
    from: raw.from,
    ...(raw.to ? { to: raw.to } : {}),
    ...(raw.budgetRevenue !== undefined ? { budgetRevenue: round2(Number(raw.budgetRevenue) || 0) } : {}),
    ...(raw.budgetCost !== undefined ? { budgetCost: round2(Number(raw.budgetCost) || 0) } : {}),
    status: statusOf(raw.status),
    tasks: tasks.map((task, index) => normalizeTask(task, `${id || 'project'}-t${index + 1}`)),
    ...(raw.notes?.trim() ? { notes: raw.notes.trim() } : {}),
  };
}

function normalizeTask(raw: ProjectTask, fallbackId: string): ProjectTask {
  const id = String(raw?.id ?? '').trim() || fallbackId;
  return {
    id,
    title: String(raw?.title ?? '').trim(),
    ...(raw?.owner?.trim() ? { owner: raw.owner.trim() } : {}),
    ...(raw?.dueDate ? { dueDate: raw.dueDate } : {}),
    done: Boolean(raw?.done),
    ...(raw?.doneAt ? { doneAt: raw.doneAt as ISODateTime } : {}),
    ...(raw?.notes?.trim() ? { notes: raw.notes.trim() } : {}),
  };
}

/**
 * What stops a project being stored. Same list for the dialog and the store, so the row an
 * operator saves is the row that was checked.
 */
export function projectErrors(
  project: Project,
  options: { projects: Project[] } = { projects: [] },
): string[] {
  const errors: string[] = [];
  const name = project.name.trim();
  if (!name) {
    errors.push('Give the project a name — vouchers and tasks are booked against it.');
  } else if (
    options.projects.some(
      (other) => other.id !== project.id && other.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    errors.push(`${name} already exists.`);
  }
  if (!project.from) errors.push('A project needs a start date.');
  if (project.to && project.from && project.to < project.from) {
    errors.push('The finish date cannot fall before the start.');
  }
  if ((project.budgetRevenue ?? 0) < 0 || (project.budgetCost ?? 0) < 0) {
    errors.push('A budget cannot be negative.');
  }
  if (!STATUS_IDS.includes(project.status)) {
    errors.push('Pick a project status.');
  }
  const titles = new Set<string>();
  for (const task of project.tasks ?? []) {
    const title = task.title.trim();
    if (!title) {
      errors.push('Every task needs a title.');
      break;
    }
    if (titles.has(title.toLowerCase())) {
      errors.push(`“${title}” is listed twice.`);
      break;
    }
    titles.add(title.toLowerCase());
  }
  return errors;
}

/**
 * Ids and names both resolve, because a payload may carry the name the operator saw rather
 * than the id the master holds. An unknown name resolves to nothing, which is the same
 * outcome as a line that was never tagged.
 */
export function resolveProjectId(raw: string | undefined, projects: Project[]): string | null {
  const needle = (raw ?? '').trim();
  if (!needle) return null;
  const byId = projects.find((project) => project.id === needle);
  if (byId) return byId.id;
  const lower = needle.toLowerCase();
  const byName = projects.find((project) => project.name.trim().toLowerCase() === lower);
  return byName?.id ?? null;
}

/** Vouchers booked to a project — the number that makes deleting one a decision, not a click. */
export function projectUsage(dataset: ErpDataset, projectId: string): number {
  const projects = dataset.projects ?? [];
  const target = resolveProjectId(projectId, projects);
  if (!target) return 0;
  return dataset.vouchers.filter(
    (voucher) =>
      !voucher.deleted &&
      (resolveProjectId(voucher.projectId, projects) === target ||
        voucher.lines.some((line) => resolveProjectId(line.projectId, projects) === target) ||
        (voucher.consumption ?? []).some(
          (line) => resolveProjectId(line.projectId, projects) === target,
        )),
  ).length;
}

export interface ProjectPosting {
  voucherId: string;
  voucherNumber: string;
  date: ISODate;
  ledgerName: string;
  projectId: string;
  revenue: number;
  cost: number;
}

function postedVouchers(dataset: ErpDataset): Voucher[] {
  // Deliberately local rather than importing `cost.ts`: the dataset hydrator imports this
  // module, and a cycle through the cost module would pull the whole report engine in at
  // hydration time for no benefit.
  return dataset.vouchers.filter(
    (voucher) =>
      !voucher.deleted &&
      !voucher.optional &&
      (voucher.status === undefined || voucher.status === 'posted'),
  );
}

function ledgerGroupIndex(dataset: ErpDataset): (name: string) => string {
  const map = new Map<string, string>();
  for (const entry of dataset.ledgers) {
    const key = entry.ledgerName.trim().toLowerCase();
    if (!map.has(key)) map.set(key, entry.group);
  }
  for (const account of dataset.accounts) {
    map.set(account.name.trim().toLowerCase(), account.group);
  }
  return (name: string) => map.get(name.trim().toLowerCase()) ?? '';
}

/** Revenue and cost side of a posting, by ledger group. Everything else moves no profit. */
function sidesOf(group: string): { revenue: boolean; cost: boolean } {
  if (group === 'sales' || group === 'income') return { revenue: true, cost: false };
  if (group === 'expense' || group === 'purchase') return { revenue: false, cost: true };
  return { revenue: false, cost: false };
}

/** A line belongs to the project named on it, falling back to the voucher's own tag. */
function lineProjectId(
  line: VoucherLine,
  fallbackProjectId: string | undefined,
  projects: Project[],
): string | null {
  return resolveProjectId(line.projectId ?? fallbackProjectId, projects);
}

/** Every revenue or cost line booked to a project in the window. */
export function projectPostings(
  dataset: ErpDataset,
  options: { from?: ISODate; to?: ISODate } = {},
): ProjectPosting[] {
  const projects = dataset.projects ?? [];
  if (projects.length === 0) return [];
  const groupOf = ledgerGroupIndex(dataset);
  const rows: ProjectPosting[] = [];
  for (const voucher of postedVouchers(dataset)) {
    if (options.from && voucher.date < options.from) continue;
    if (options.to && voucher.date > options.to) continue;
    for (const line of [...voucher.lines, ...(voucher.consumption ?? [])]) {
      const hit = lineProjectId(line, voucher.projectId, projects);
      if (!hit) continue;
      const group = groupOf(line.ledgerName);
      const sides = sidesOf(group);
      if (!sides.revenue && !sides.cost) continue;
      const amount = round2(Number(line.taxable) || 0);
      rows.push({
        voucherId: voucher.id,
        voucherNumber: voucher.number,
        date: voucher.date,
        ledgerName: line.ledgerName,
        projectId: hit,
        revenue: sides.revenue ? amount : 0,
        cost: sides.cost ? amount : 0,
      });
    }
  }
  return rows;
}

export interface ProjectTaskStats {
  total: number;
  done: number;
  open: number;
  overdue: number;
}

export function projectTaskStats(project: Project, asOf: ISODate): ProjectTaskStats {
  const tasks = project.tasks ?? [];
  const done = tasks.filter((task) => task.done).length;
  const overdue = tasks.filter((task) => !task.done && task.dueDate && task.dueDate < asOf).length;
  return { total: tasks.length, done, open: tasks.length - done, overdue };
}

export interface ProjectRow {
  id: string;
  name: string;
  customerName?: string;
  manager?: string;
  status: ProjectStatus;
  from: ISODate;
  to?: ISODate;
  budgetRevenue: number;
  budgetCost: number;
  plannedProfit: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPercent: number | null;
  /** Actual profit against the plan; negative is a job that earned less than promised. */
  profitVariance: number;
  /** Budget less actual cost; positive is money still unspent. */
  costHeadroom: number;
  lines: number;
  vouchers: number;
  tasks: ProjectTaskStats;
}

export interface ProjectReport {
  rows: ProjectRow[];
  revenue: number;
  cost: number;
  profit: number;
  plannedProfit: number;
  budgetRevenue: number;
  budgetCost: number;
  tasksOverdue: number;
  from?: ISODate;
  to?: ISODate;
}

/**
 * Profitability of every project in the window (P-036). A project with postings but no plan
 * still reports its actuals; a plan with no postings shows zero actuals against its budget,
 * which is the truthful reading of "nothing has been billed yet".
 */
export function projectProfitability(
  dataset: ErpDataset,
  options: { from?: ISODate; to?: ISODate; asOf?: ISODate; includeClosed?: boolean } = {},
): ProjectReport {
  const projects = dataset.projects ?? [];
  const asOf = options.asOf ?? options.to ?? (new Date().toISOString().slice(0, 10) as ISODate);
  const postings = projectPostings(dataset, options);
  const windowVouchers = new Map<string, Set<string>>();
  const byProject = new Map<string, ProjectPosting[]>();
  for (const posting of postings) {
    const list = byProject.get(posting.projectId) ?? [];
    list.push(posting);
    byProject.set(posting.projectId, list);
    const set = windowVouchers.get(posting.projectId) ?? new Set<string>();
    set.add(posting.voucherId);
    windowVouchers.set(posting.projectId, set);
  }

  const rows: ProjectRow[] = projects
    .filter((project) => options.includeClosed || project.status !== 'closed')
    .map((project) => {
      const list = byProject.get(project.id) ?? [];
      const revenue = round2(list.reduce((sum, row) => sum + row.revenue, 0));
      const cost = round2(list.reduce((sum, row) => sum + row.cost, 0));
      const budgetRevenue = round2(project.budgetRevenue ?? 0);
      const budgetCost = round2(project.budgetCost ?? 0);
      const plannedProfit = round2(budgetRevenue - budgetCost);
      const profit = round2(revenue - cost);
      return {
        id: project.id,
        name: project.name,
        customerName: project.customerName,
        manager: project.manager,
        status: project.status,
        from: project.from,
        to: project.to,
        budgetRevenue,
        budgetCost,
        plannedProfit,
        revenue,
        cost,
        profit,
        marginPercent: revenue > 0 ? round2((profit / revenue) * 100) : null,
        profitVariance: round2(profit - plannedProfit),
        costHeadroom: round2(budgetCost - cost),
        lines: list.length,
        vouchers: windowVouchers.get(project.id)?.size ?? 0,
        tasks: projectTaskStats(project, asOf),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));

  return {
    rows,
    revenue: round2(rows.reduce((sum, row) => sum + row.revenue, 0)),
    cost: round2(rows.reduce((sum, row) => sum + row.cost, 0)),
    profit: round2(rows.reduce((sum, row) => sum + row.profit, 0)),
    plannedProfit: round2(rows.reduce((sum, row) => sum + row.plannedProfit, 0)),
    budgetRevenue: round2(rows.reduce((sum, row) => sum + row.budgetRevenue, 0)),
    budgetCost: round2(rows.reduce((sum, row) => sum + row.budgetCost, 0)),
    tasksOverdue: rows.reduce((sum, row) => sum + row.tasks.overdue, 0),
    from: options.from,
    to: options.to,
  };
}

export interface DueTask {
  projectId: string;
  projectName: string;
  task: ProjectTask;
  overdue: boolean;
}

/** Open tasks across every live project, soonest due first; undated tasks sort last. */
export function dueTasks(dataset: ErpDataset, asOf: ISODate): DueTask[] {
  const rows: DueTask[] = [];
  for (const project of dataset.projects ?? []) {
    if (project.status === 'closed') continue;
    for (const task of project.tasks ?? []) {
      if (task.done) continue;
      rows.push({
        projectId: project.id,
        projectName: project.name,
        task,
        overdue: Boolean(task.dueDate && task.dueDate < asOf),
      });
    }
  }
  return rows.sort((left, right) => {
    if (!left.task.dueDate && !right.task.dueDate) return left.task.title.localeCompare(right.task.title);
    if (!left.task.dueDate) return 1;
    if (!right.task.dueDate) return -1;
    return left.task.dueDate.localeCompare(right.task.dueDate);
  });
}
