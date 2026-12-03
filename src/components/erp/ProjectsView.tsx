import { CalendarClock, Download, FolderKanban, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { fyBounds } from '@/lib/date';
import { uid } from '@/lib/id';
import { formatINR, round2, toNumber } from '@/lib/money';
import {
  PROJECT_STATUSES,
  dueTasks,
  projectErrors,
  projectProfitability,
  projectUsage,
  type ProjectRow,
} from '@/lib/projects';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Project, ProjectStatus, ProjectTask } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-036 — projects and tasks with profitability.
 *
 * The screen owns the plan and the task list; the money comes from the vouchers tagged with the
 * project on the entry screen. A closed project keeps its row and its figures for the record,
 * and is hidden from the working list unless the operator asks for it.
 */

const STATUS_TONE: Record<ProjectStatus, string> = {
  open: 'bg-emerald-100 text-emerald-900',
  'on-hold': 'bg-amber-100 text-amber-900',
  closed: 'bg-muted text-muted-foreground',
};

interface TaskDraft {
  id: string;
  title: string;
  owner: string;
  dueDate: string;
  done: boolean;
}

interface ProjectDraft {
  id: string;
  name: string;
  customerName: string;
  manager: string;
  from: string;
  to: string;
  budgetRevenue: string;
  budgetCost: string;
  status: ProjectStatus;
  notes: string;
  tasks: TaskDraft[];
}

function blankDraft(today: ISODate): ProjectDraft {
  return {
    id: uid('prj'),
    name: '',
    customerName: '',
    manager: '',
    from: today,
    to: '',
    budgetRevenue: '',
    budgetCost: '',
    status: 'open',
    notes: '',
    tasks: [],
  };
}

function draftOf(project: Project): ProjectDraft {
  return {
    id: project.id,
    name: project.name,
    customerName: project.customerName ?? '',
    manager: project.manager ?? '',
    from: project.from,
    to: project.to ?? '',
    budgetRevenue: project.budgetRevenue === undefined ? '' : String(project.budgetRevenue),
    budgetCost: project.budgetCost === undefined ? '' : String(project.budgetCost),
    status: project.status,
    notes: project.notes ?? '',
    tasks: project.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      owner: task.owner ?? '',
      dueDate: task.dueDate ?? '',
      done: task.done,
    })),
  };
}

function projectOf(draft: ProjectDraft): Project {
  return {
    id: draft.id,
    name: draft.name,
    customerName: draft.customerName,
    manager: draft.manager,
    from: draft.from as ISODate,
    ...(draft.to ? { to: draft.to as ISODate } : {}),
    ...(draft.budgetRevenue.trim() ? { budgetRevenue: round2(toNumber(draft.budgetRevenue)) } : {}),
    ...(draft.budgetCost.trim() ? { budgetCost: round2(toNumber(draft.budgetCost)) } : {}),
    status: draft.status,
    tasks: draft.tasks.map(
      (task): ProjectTask => ({
        id: task.id,
        title: task.title,
        ...(task.owner.trim() ? { owner: task.owner.trim() } : {}),
        ...(task.dueDate ? { dueDate: task.dueDate as ISODate } : {}),
        done: task.done,
      }),
    ),
    ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
  };
}

function cvsRows(rows: ProjectRow[]): (string | number)[][] {
  return [
    [
      'Project',
      'Customer',
      'Status',
      'From',
      'To',
      'Budget revenue',
      'Budget cost',
      'Revenue',
      'Cost',
      'Profit',
      'Margin %',
      'Profit vs plan',
      'Cost headroom',
      'Open tasks',
      'Overdue tasks',
    ],
    ...rows.map((row) => [
      row.name,
      row.customerName ?? '',
      row.status,
      row.from,
      row.to ?? '',
      row.budgetRevenue,
      row.budgetCost,
      row.revenue,
      row.cost,
      row.profit,
      row.marginPercent ?? '',
      row.profitVariance,
      row.costHeadroom,
      row.tasks.open,
      row.tasks.overdue,
    ]),
  ];
}

export function ProjectsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const { can, operator } = useOperator();
  const actor = () => operator?.name || client.ownerName || 'Owner';

  const [range, setRange] = useState<'fy' | 'all'>('fy');
  const [includeClosed, setIncludeClosed] = useState(false);
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [tried, setTried] = useState(false);
  const [showTasks, setShowTasks] = useState(true);

  const bounds = fyBounds(today);
  const from = range === 'fy' ? (bounds.from as ISODate) : undefined;
  const report = useMemo(
    () => projectProfitability(dataset, { from, to: today, asOf: today, includeClosed }),
    [dataset, from, today, includeClosed],
  );
  const tasks = useMemo(() => dueTasks(dataset, today), [dataset, today]);
  const draftErrors = useMemo(
    () =>
      draft
        ? projectErrors(projectOf(draft), { projects: dataset.projects ?? [] })
        : [],
    [draft, dataset.projects],
  );

  function guard(): boolean {
    if (!can('masters.manage')) {
      toast(
        `${operator?.name ?? 'This role'} cannot change company masters, so projects stay read-only here.`,
        'error',
      );
      return false;
    }
    return true;
  }

  function openNew() {
    if (!guard()) return;
    setTried(false);
    setDraft(blankDraft(today));
  }

  function openEdit(project: Project) {
    if (!guard()) return;
    setTried(false);
    setDraft(draftOf(project));
  }

  function patchDraft(patch: Partial<ProjectDraft>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  function patchTask(id: string, patch: Partial<TaskDraft>) {
    setDraft((current) =>
      current
        ? {
            ...current,
            tasks: current.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
          }
        : current,
    );
  }

  function addTask() {
    setDraft((current) =>
      current
        ? {
            ...current,
            tasks: [...current.tasks, { id: uid('ptk'), title: '', owner: '', dueDate: '', done: false }],
          }
        : current,
    );
  }

  function saveDraft() {
    if (!draft) return;
    setTried(true);
    const errors = projectErrors(projectOf(draft), { projects: dataset.projects ?? [] });
    if (errors.length) {
      toast(errors[0], 'error');
      return;
    }
    const project = projectOf(draft);
    dispatch({ type: 'project/save', clientId: client.id, project, actor: actor() });
    setDraft(null);
    setTried(false);
    toast(`${project.name} saved. Vouchers tagged with it now report against its plan.`, 'success');
  }

  function removeProject(project: Project) {
    if (!guard()) return;
    const used = projectUsage(dataset, project.id);
    if (used > 0) {
      toast(
        `${project.name} has ${used} voucher${used === 1 ? '' : 's'} booked to it. Untag or delete those first — deleting the project would orphan their money.`,
        'error',
      );
      return;
    }
    if (!window.confirm(`Delete project ${project.name}? No vouchers are tagged to it.`)) return;
    dispatch({ type: 'project/delete', clientId: client.id, id: project.id, actor: actor() });
    toast(`${project.name} deleted.`, 'default');
  }

  function toggleTask(project: Project, task: ProjectTask) {
    if (!guard()) return;
    const next: Project = {
      ...project,
      tasks: project.tasks.map((row) => (row.id === task.id ? { ...row, done: !row.done } : row)),
    };
    dispatch({ type: 'project/save', clientId: client.id, project: next, actor: actor() });
    toast(
      task.done ? `${task.title} re-opened.` : `${task.title} marked done.`,
      task.done ? 'default' : 'success',
    );
  }

  const projectsById = new Map((dataset.projects ?? []).map((project) => [project.id, project]));
  const closedCount = (dataset.projects ?? []).filter((project) => project.status === 'closed').length;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            P-036 Projects &amp; tasks · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Project profitability</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Report period"
            value={range}
            onChange={(id) => setRange(id as 'fy' | 'all')}
            items={[
              { id: 'fy', label: 'This FY' },
              { id: 'all', label: 'All periods' },
            ]}
          />
          <Button
            variant="ghost"
            onClick={() => {
              setIncludeClosed((current) => !current);
            }}
          >
            {includeClosed ? `Hide ${closedCount} closed` : `Show ${closedCount} closed`}
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(`projects-${today}.csv`, toCsv(cvsRows(report.rows)), 'text/csv')
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Profitability CSV
          </Button>
          <Button onClick={openNew}>
            <Plus className="mr-1 size-4" aria-hidden />
            New project
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Revenue booked"
          value={formatINR(report.revenue)}
          note={`${report.rows.length} project${report.rows.length === 1 ? '' : 's'} in view`}
        />
        <KpiCard label="Cost booked" value={formatINR(report.cost)} note="purchases and expenses tagged to a project" />
        <KpiCard
          label="Profit"
          value={formatINR(report.profit)}
          note={report.plannedProfit ? `plan ${formatINR(report.plannedProfit)}` : 'no plan typed yet'}
        />
        <KpiCard
          label="Tasks overdue"
          value={String(report.tasksOverdue)}
          note={`${tasks.length} open task${tasks.length === 1 ? '' : 's'} across live projects`}
        />
      </div>

      <Table minWidth={1180}>
        <THead>
          <Tr>
            <Th>Project</Th>
            <Th>Status</Th>
            <Th>Period</Th>
            <Th align="right">Plan revenue</Th>
            <Th align="right">Revenue</Th>
            <Th align="right">Cost</Th>
            <Th align="right">Profit</Th>
            <Th align="right">Margin</Th>
            <Th align="right">Vs plan</Th>
            <Th align="right">Cost headroom</Th>
            <Th align="right">Tasks</Th>
            <Th align="right">Action</Th>
          </Tr>
        </THead>
        {report.rows.length === 0 ? (
          <Tr>
            <Td colSpan={12} className="text-muted-foreground">
              No projects yet. A project is a job with a plan: create one here, then tag its sales
              and purchase vouchers on the entry screen and the profit arrives by itself.
            </Td>
          </Tr>
        ) : null}
        {report.rows.map((row) => {
          const project = projectsById.get(row.id);
          return (
            <Tr key={row.id}>
              <Td>
                <button
                  type="button"
                  className="text-left font-medium underline-offset-2 hover:underline"
                  onClick={() => (project ? openEdit(project) : undefined)}
                >
                  {row.name}
                </button>
                <p className="text-[11px] text-muted-foreground">
                  {[row.customerName, row.manager ? `led by ${row.manager}` : '', `${row.vouchers} voucher${row.vouchers === 1 ? '' : 's'}`]
                    .filter(Boolean)
                    .join(' · ') || 'no customer or manager'}
                </p>
              </Td>
              <Td>
                <span
                  className={cn(
                    'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                    STATUS_TONE[row.status],
                  )}
                >
                  {PROJECT_STATUSES.find((entry) => entry.id === row.status)?.label ?? row.status}
                </span>
              </Td>
              <Td mono className="text-xs">
                {row.from}
                {row.to ? ` → ${row.to}` : ''}
              </Td>
              <Td align="right" mono>
                {row.budgetRevenue ? formatINR(row.budgetRevenue) : '—'}
              </Td>
              <Td align="right" mono>
                {formatINR(row.revenue)}
              </Td>
              <Td align="right" mono>
                {formatINR(row.cost)}
                {row.budgetCost ? (
                  <p className="text-[10px] text-muted-foreground">plan {formatINR(row.budgetCost)}</p>
                ) : null}
              </Td>
              <Td align="right" mono className={cn('font-semibold', row.profit < 0 && 'text-brand-red')}>
                {formatINR(row.profit)}
              </Td>
              <Td align="right" mono>
                {row.marginPercent === null ? '—' : `${row.marginPercent}%`}
              </Td>
              <Td
                align="right"
                mono
                className={cn(row.profitVariance < 0 ? 'text-brand-red' : 'text-brand-green')}
              >
                {row.plannedProfit === 0 && row.budgetRevenue === 0
                  ? '—'
                  : `${row.profitVariance < 0 ? '−' : '+'}${formatINR(Math.abs(row.profitVariance))}`}
              </Td>
              <Td align="right" mono className={cn(row.costHeadroom < 0 && 'text-brand-red')}>
                {row.budgetCost ? formatINR(row.costHeadroom) : '—'}
              </Td>
              <Td align="right" mono className={cn(row.tasks.overdue > 0 && 'text-amber-700')}>
                {row.tasks.open} open
                {row.tasks.overdue ? ` · ${row.tasks.overdue} late` : ''}
                <p className="text-[10px] text-muted-foreground">
                  {row.tasks.done}/{row.tasks.total} done
                </p>
              </Td>
              <Td align="right">
                <div className="flex justify-end gap-1">
                  <Button variant="link" size="sm" onClick={() => (project ? openEdit(project) : undefined)}>
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${row.name}`}
                    onClick={() => (project ? removeProject(project) : undefined)}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </Td>
            </Tr>
          );
        })}
      </Table>
      <p className="text-xs text-muted-foreground">
        Profit is revenue-group lines less expense and purchase lines on posted vouchers tagged
        with the project, so it reconciles to the ledger. A project with no plan still reports what
        was booked; a plan with no postings shows nothing billed yet.
      </p>

      <div className="space-y-2">
        <button
          type="button"
          className="flex items-center gap-2 font-serif text-lg"
          onClick={() => setShowTasks((current) => !current)}
        >
          <CalendarClock className="size-4" aria-hidden />
          Open tasks
          <span className="font-mono text-xs text-muted-foreground">{tasks.length}</span>
        </button>
        {showTasks ? (
          <Table minWidth={760}>
            <THead>
              <Tr>
                <Th>Task</Th>
                <Th>Project</Th>
                <Th>Owner</Th>
                <Th>Due</Th>
                <Th align="right">Action</Th>
              </Tr>
            </THead>
            {tasks.length === 0 ? (
              <Tr>
                <Td colSpan={5} className="text-muted-foreground">
                  Nothing open. Tasks are added on the project dialog, and closing one keeps it on
                  the project's record.
                </Td>
              </Tr>
            ) : null}
            {tasks.map((entry) => (
              <Tr key={`${entry.projectId}-${entry.task.id}`}>
                <Td>
                  {entry.task.title}
                  {entry.overdue ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-[10px] uppercase text-amber-700">
                      <TriangleAlert className="size-3" aria-hidden />
                      overdue
                    </span>
                  ) : null}
                </Td>
                <Td className="text-xs">{entry.projectName}</Td>
                <Td className="text-xs text-muted-foreground">{entry.task.owner ?? '—'}</Td>
                <Td mono className={cn('text-xs', entry.overdue && 'text-amber-700')}>
                  {entry.task.dueDate ?? '—'}
                </Td>
                <Td align="right">
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => {
                      const project = projectsById.get(entry.projectId);
                      if (project) toggleTask(project, entry.task);
                    }}
                  >
                    Mark done
                  </Button>
                </Td>
              </Tr>
            ))}
          </Table>
        ) : null}
      </div>

      <Dialog
        open={Boolean(draft)}
        onClose={() => {
          setDraft(null);
          setTried(false);
        }}
        title={draft && (dataset.projects ?? []).some((project) => project.id === draft.id) ? `Edit ${draft.name || 'project'}` : 'New project'}
        description="The plan is what the figures are compared with. Revenue and cost are read from the vouchers tagged with this project — nothing is typed for them here."
        size="lg"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setTried(false);
              }}
            >
              Cancel
            </Button>
            <Button onClick={saveDraft}>Save project</Button>
          </>
        }
      >
        {draft ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Project name" className="sm:col-span-2">
              <Input
                value={draft.name}
                onChange={(event) => patchDraft({ name: event.target.value })}
                placeholder="Mumbai factory fit-out"
                data-autofocus
              />
            </Field>
            <Field label="Customer / party">
              <Input
                value={draft.customerName}
                onChange={(event) => patchDraft({ customerName: event.target.value })}
                placeholder="Nexora Textiles Pvt Ltd"
              />
            </Field>
            <Field label="Manager">
              <Input
                value={draft.manager}
                onChange={(event) => patchDraft({ manager: event.target.value })}
                placeholder="Who runs the job"
              />
            </Field>
            <Field label="Start date">
              <Input
                type="date"
                value={draft.from}
                onChange={(event) => patchDraft({ from: event.target.value })}
              />
            </Field>
            <Field label="Finish date (optional)">
              <Input
                type="date"
                value={draft.to}
                onChange={(event) => patchDraft({ to: event.target.value })}
              />
            </Field>
            <Field label="Plan revenue (₹)" hint="what the job was sold for">
              <Input
                inputMode="decimal"
                value={draft.budgetRevenue}
                onChange={(event) => patchDraft({ budgetRevenue: event.target.value })}
                placeholder="2500000"
              />
            </Field>
            <Field label="Plan cost (₹)" hint="the cost ceiling the headroom is measured against">
              <Input
                inputMode="decimal"
                value={draft.budgetCost}
                onChange={(event) => patchDraft({ budgetCost: event.target.value })}
                placeholder="1800000"
              />
            </Field>
            <Field label="Status">
              <Select
                value={draft.status}
                onChange={(event) => patchDraft({ status: event.target.value as ProjectStatus })}
              >
                {PROJECT_STATUSES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Notes" className="sm:col-span-2">
              <Input
                value={draft.notes}
                onChange={(event) => patchDraft({ notes: event.target.value })}
                placeholder="Site handover in March"
              />
            </Field>

            <div className="space-y-2 sm:col-span-2">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Tasks
                </p>
                <Button variant="ghost" size="sm" onClick={addTask}>
                  <Plus className="mr-1 size-3.5" aria-hidden />
                  Add task
                </Button>
              </div>
              {draft.tasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No tasks. A task is a line with an owner and a due date; the Projects screen lists
                  the open ones and flags the late ones.
                </p>
              ) : null}
              {draft.tasks.map((task) => (
                <div key={task.id} className="grid gap-2 sm:grid-cols-[1fr_140px_150px_auto_auto]">
                  <Input
                    aria-label="Task title"
                    value={task.title}
                    onChange={(event) => patchTask(task.id, { title: event.target.value })}
                    placeholder="Order the switchgear"
                  />
                  <Input
                    aria-label="Task owner"
                    value={task.owner}
                    onChange={(event) => patchTask(task.id, { owner: event.target.value })}
                    placeholder="Owner"
                  />
                  <Input
                    aria-label="Task due date"
                    type="date"
                    value={task.dueDate}
                    onChange={(event) => patchTask(task.id, { dueDate: event.target.value })}
                  />
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={task.done}
                      onChange={(event) => patchTask(task.id, { done: event.target.checked })}
                    />
                    done
                  </label>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Remove task"
                    onClick={() =>
                      patchDraft({ tasks: draft.tasks.filter((row) => row.id !== task.id) })
                    }
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              ))}
            </div>

            {tried && draftErrors.length ? (
              <ul className="list-disc space-y-1 rounded-sm border border-red-300 bg-red-50 p-2 pl-6 text-sm text-red-900 sm:col-span-2">
                {draftErrors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <FolderKanban className="size-3" aria-hidden />
        A project is an attribute of a posting, not a ledger — its figures are read from the
        vouchers booked to it, and deleting one is refused while any voucher still names it.
      </p>
    </section>
  );
}
