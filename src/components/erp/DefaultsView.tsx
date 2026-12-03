import { ArrowLeftRight, Download, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { VOUCHER_META, VOUCHER_ORDER } from '@/lib/constants';
import { uid } from '@/lib/id';
import {
  CLASS_TYPES,
  describeClassLine,
  normalizeVoucherClass,
  voucherClassErrors,
  voucherClassUsage,
} from '@/lib/voucherClasses';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type {
  VoucherClass,
  VoucherClassLine,
  VoucherDefaultAllocation,
  VoucherType,
} from '@/types/erp';
import { useOperator } from './OperatorContext';


/**
 * P-072 — default accounting entries (blueprint §17, parity P-072).
 *
 * BUSY keeps this table under F12 > Accounting Defaults: the Dr/Cr pair a voucher type
 * opens with, so a shop that banks its cash every evening does not type the same two
 * heads again on the fortieth contra. This screen is that table.
 *
 * The important limit, and the reason the screen is small: a default only ever
 * pre-fills. Three voucher types take their entry from heads the operator names —
 * contra, journal and the expense report — and those are the three a default can
 * actually drive. Sales, purchase, receipt, payment, the two notes and the two stock
 * types derive their entry from the party, the items and the mode of payment, so a
 * stored Dr/Cr pair would either be ignored or overwrite a real posting, and the
 * order-class documents do not reach the books at all. Those rows are listed as what
 * they are so the screen tells the truth about the whole voucher set.
 *
 * Nothing here posts anything by itself. A default that keyed an amount would put money
 * in the books that nobody entered, so amounts stay on the voucher.
 */

/** The types whose heads the operator types, so the only ones a default can drive. */
const HEAD_TYPES = ['contra', 'journal', 'expense_report'] as const;
type HeadType = (typeof HEAD_TYPES)[number];

const isHeadType = (type: VoucherType): type is HeadType =>
  (HEAD_TYPES as readonly VoucherType[]).includes(type);

/** A sensible starting pair for a company that has not decided yet — never saved on its own. */
const SUGGESTIONS: Record<HeadType, { debit: string; credit: string }> = {
  contra: { debit: 'Bank', credit: 'Cash' },
  journal: { debit: 'Office rent', credit: 'Cash' },
  expense_report: { debit: 'Office rent', credit: 'Cash' },
};

type RowKind = 'head' | 'derived' | 'document';

interface DefaultRow {
  type: VoucherType;
  label: string;
  shortcut: string;
  kind: RowKind;
  entry: VoucherDefaultAllocation | null;
}

const KIND_NOTE: Record<RowKind, string> = {
  head: 'Opens on these heads',
  derived: 'Derived by the engine',
  document: 'No effect on the books',
};

function quote(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function DefaultsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);

  const [editing, setEditing] = useState<VoucherType | null>(null);
  const [debit, setDebit] = useState('');
  const [credit, setCredit] = useState('');
  const [note, setNote] = useState('');

  const actor = () => operator?.name || client.ownerName || 'Author';

  const rows = useMemo<DefaultRow[]>(
    () =>
      VOUCHER_ORDER.map((type) => ({
        type,
        label: VOUCHER_META[type].label,
        shortcut: VOUCHER_META[type].shortcut,
        kind: !VOUCHER_META[type].posting
          ? 'document'
          : isHeadType(type)
            ? 'head'
            : 'derived',
        entry: dataset.defaults.find((entry) => entry.voucherType === type) ?? null,
      })),
    [dataset.defaults],
  );

  const headRows = rows.filter((row) => row.kind === 'head');
  const configured = headRows.filter((row) => row.entry).length;
  const derived = rows.filter((row) => row.kind === 'derived').length;
  const documents = rows.filter((row) => row.kind === 'document').length;

  /** Every ledger name the company owns, plus a head a saved default still points at. */
  const ledgerNames = useMemo(() => {
    const names = new Set(dataset.accounts.map((account) => account.name.trim()).filter(Boolean));
    dataset.defaults.forEach((entry) => {
      if (entry.debitLedger.trim()) names.add(entry.debitLedger.trim());
      if (entry.creditLedger.trim()) names.add(entry.creditLedger.trim());
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [dataset.accounts, dataset.defaults]);

  /**
   * A default left behind by a renamed or deleted ledger is the trap this table has to
   * watch: the entry screen would happily open on a head that no longer exists.
   */
  const missing = useMemo(() => {
    const owned = new Set(dataset.accounts.map((account) => account.name.trim().toLowerCase()));
    return dataset.defaults
      .flatMap((entry) => [
        { type: entry.voucherType, ledger: entry.debitLedger },
        { type: entry.voucherType, ledger: entry.creditLedger },
      ])
      .filter((row) => row.ledger.trim() && !owned.has(row.ledger.trim().toLowerCase()));
  }, [dataset.accounts, dataset.defaults]);

  const openForm = (type: VoucherType) => {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot change company settings, so the default stays as it is.`, 'error');
      return;
    }
    const held = dataset.defaults.find((entry) => entry.voucherType === type);
    const suggestion = isHeadType(type) ? SUGGESTIONS[type] : null;
    setEditing(type);
    setDebit(held?.debitLedger ?? suggestion?.debit ?? '');
    setCredit(held?.creditLedger ?? suggestion?.credit ?? '');
    setNote(held?.narration ?? '');
  };

  const closeForm = () => {
    setEditing(null);
    setDebit('');
    setCredit('');
    setNote('');
  };

  const save = () => {
    if (!editing) return;
    const debitName = debit.trim();
    const creditName = credit.trim();
    if (!debitName || !creditName) {
      toast('Both a debit head and a credit head are needed — blank is treated as no default.', 'error');
      return;
    }
    if (debitName.toLowerCase() === creditName.toLowerCase()) {
      toast('The debit and the credit head must be different, or the entry moves nothing.', 'error');
      return;
    }
    dispatch({
      type: 'defaults/save',
      clientId: client.id,
      entry: {
        voucherType: editing,
        debitLedger: debitName,
        creditLedger: creditName,
        ...(note.trim() ? { narration: note.trim() } : {}),
      },
      actor: actor(),
    });
    toast(
      `${VOUCHER_META[editing].label} now opens on Dr ${debitName} · Cr ${creditName}. The amount still comes from the voucher.`,
      'success',
    );
    closeForm();
  };

  const remove = (type: VoucherType) => {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot change company settings.`, 'error');
      return;
    }
    if (!window.confirm(`Remove the default Dr/Cr heads for ${VOUCHER_META[type].label}?`)) return;
    dispatch({ type: 'defaults/delete', clientId: client.id, voucherType: type, actor: actor() });
    toast(`${VOUCHER_META[type].label} falls back to its standard opening.`, 'default');
  };

  // P-071 — the class dialog. The draft is edited whole and validated by the same function the
  // store runs, so what the dialog accepts is exactly what the reducer will keep.
  const [classDraft, setClassDraft] = useState<VoucherClass | null>(null);
  const [classTried, setClassTried] = useState(false);
  const voucherClasses = dataset.voucherClasses ?? [];
  const draftErrors = classDraft
    ? voucherClassErrors(normalizeVoucherClass(classDraft), {
        accounts: dataset.accounts,
        classes: voucherClasses,
      })
    : [];

  const openClass = (held: VoucherClass | null) => {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot change company settings, so the classes stay as they are.`, 'error');
      return;
    }
    setClassTried(false);
    setClassDraft(
      held
        ? { ...held, lines: held.lines.map((line) => ({ ...line })) }
        : { id: uid('vcl'), name: '', note: '', lines: [] },
    );
  };

  const closeClass = () => {
    setClassDraft(null);
    setClassTried(false);
  };

  const patchClassLine = (index: number, patch: Partial<VoucherClassLine>) => {
    setClassDraft((draft) =>
      draft
        ? { ...draft, lines: draft.lines.map((line, at) => (at === index ? { ...line, ...patch } : line)) }
        : draft,
    );
  };

  const addClassLine = () => {
    setClassDraft((draft) => {
      if (!draft) return draft;
      const taken = new Set(draft.lines.map((line) => line.voucherType));
      const next = CLASS_TYPES.find((entry) => !taken.has(entry));
      if (!next) return draft;
      return { ...draft, lines: [...draft.lines, { voucherType: next, debitLedger: '', creditLedger: '' }] };
    });
  };

  const removeClassLine = (index: number) => {
    setClassDraft((draft) =>
      draft ? { ...draft, lines: draft.lines.filter((_, at) => at !== index) } : draft,
    );
  };

  const saveClass = () => {
    if (!classDraft) return;
    setClassTried(true);
    const normalized = normalizeVoucherClass(classDraft);
    const errors = voucherClassErrors(normalized, {
      accounts: dataset.accounts,
      classes: voucherClasses,
    });
    if (errors.length) {
      toast(errors[0]!, 'error');
      return;
    }
    dispatch({ type: 'voucherClass/save', clientId: client.id, klass: normalized, actor: actor() });
    toast(
      `Voucher class “${normalized.name}” saved · ${normalized.lines.length} type${normalized.lines.length === 1 ? '' : 's'} locked. The entry screen now enforces it.`,
      'success',
    );
    closeClass();
  };

  const removeClass = (klass: VoucherClass) => {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot change company settings.`, 'error');
      return;
    }
    const used = voucherClassUsage(dataset, klass.id);
    if (used > 0) {
      toast(
        `${used} live voucher${used === 1 ? '' : 's'} were keyed under “${klass.name}”. Amend the class instead; a class in use cannot be deleted.`,
        'error',
      );
      return;
    }
    dispatch({ type: 'voucherClass/delete', clientId: client.id, id: klass.id, actor: actor() });
    toast(`Voucher class “${klass.name}” removed — its types open to the full desk again.`, 'default');
  };

  const exportCsv = () => {
    const lines = ['Voucher type,Shortcut,Entry source,Debit,Credit,Narration'];
    rows.forEach((row) => {
      lines.push(
        [
          quote(row.label),
          row.shortcut,
          row.entry ? 'Default kept' : KIND_NOTE[row.kind],
          quote(row.entry?.debitLedger ?? ''),
          quote(row.entry?.creditLedger ?? ''),
          quote(row.entry?.narration ?? ''),
        ].join(','),
      );
    });
    downloadText(`default-accounting-entries-${today}.csv`, `${lines.join('\n')}\n`, 'text/csv');
    toast('Default entries exported — 18 voucher types.', 'success');
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §17 Defaults · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Default accounting entries</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {HEAD_TYPES.filter((type) => !dataset.defaults.some((entry) => entry.voucherType === type)).map((type) => (
            <Button key={type} variant="ghost" onClick={() => openForm(type)}>
              <Plus className="mr-1 size-4" aria-hidden />
              {VOUCHER_META[type].label}
            </Button>
          ))}
          <Button variant="ghost" onClick={exportCsv}>
            <Download className="mr-1 size-4" aria-hidden />
            CSV
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Defaults kept"
          value={`${configured}/${headRows.length}`}
          note="the entry screen opens on these heads"
        />
        <KpiCard
          label="Derived entries"
          value={String(derived)}
          note="party, items and payment mode decide these"
        />
        <KpiCard
          label="Non-posting types"
          value={String(documents)}
          note="orders and notes that skip the books"
        />
        <KpiCard
          label="Heads pointing at nothing"
          value={String(missing.length)}
          note={missing.length ? 'renamed or deleted ledgers' : 'every default names a live ledger'}
        />
      </div>

      {missing.length ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            {missing
              .map((row) => `${VOUCHER_META[row.type].label} → ${row.ledger}`)
              .join(' · ')}{' '}
            no longer match a ledger in this company. Amend the row or remove it, or the voucher
            opens on a head that will be created again on save.
          </span>
        </p>
      ) : null}

      <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
        A default pre-fills, it never posts. Contra, journal and the expense report take their
        entry from heads the operator names, so those three are the ones worth setting; everything
        else on the voucher screen is worked out from the party, the item lines and the mode of
        payment. Cash deposited into the bank is Dr Bank, Cr Cash — that is the pair a contra
        default stores, whichever way round the two head fields read on screen.
      </p>

      <Table minWidth={900}>
        <THead>
          <Tr>
            <Th>Voucher type</Th>
            <Th>Shortcut</Th>
            <Th>Entry source</Th>
            <Th>Debit</Th>
            <Th>Credit</Th>
            <Th>Narration</Th>
            <Th align="right"> </Th>
          </Tr>
        </THead>
        {rows.map((row) => (
          <Tr key={row.type}>
            <Td className="font-medium">{row.label}</Td>
            <Td mono>{row.shortcut}</Td>
            <Td>
              <span
                className={cn(
                  'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                  row.entry
                    ? 'bg-emerald-100 text-emerald-900'
                    : row.kind === 'head'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-muted text-muted-foreground',
                )}
              >
                {row.entry ? 'Default kept' : KIND_NOTE[row.kind]}
              </span>
            </Td>
            <Td mono>{row.entry?.debitLedger ?? '—'}</Td>
            <Td mono>{row.entry?.creditLedger ?? '—'}</Td>
            <Td>{row.entry?.narration?.trim() || '—'}</Td>
            <Td align="right">
              {row.kind === 'head' ? (
                <div className="flex justify-end gap-1">
                  <Button variant="link" size="sm" onClick={() => openForm(row.type)}>
                    {row.entry ? (
                      <>
                        <Pencil className="mr-1 size-3.5" aria-hidden />
                        Amend
                      </>
                    ) : (
                      <>
                        <ArrowLeftRight className="mr-1 size-3.5" aria-hidden />
                        Set
                      </>
                    )}
                  </Button>
                  {row.entry ? (
                    <Button variant="link" size="sm" onClick={() => remove(row.type)}>
                      Remove
                    </Button>
                  ) : null}
                </div>
              ) : (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {row.kind === 'document' ? 'no entry' : 'automatic'}
                </span>
              )}
            </Td>
          </Tr>
        ))}
      </Table>

      {/* P-071 — a desk with a name. The table above pre-fills one voucher type; a class
          restricts which types a desk may raise and locks the heads they post to. */}
      <section className="space-y-3 rounded-sm border border-border p-3">
        <header className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              P-071 · F11 voucher class
            </p>
            <h3 className="font-serif text-xl leading-tight">Voucher classes</h3>
          </div>
          <Button variant="ghost" onClick={() => openClass(null)}>
            <Plus className="mr-1 size-4" aria-hidden />
            New class
          </Button>
        </header>
        <p className="text-sm text-muted-foreground">
          A class is a desk the owner sets up: the few types it may raise and the Dr/Cr heads
          those types are locked to. A cash counter class that covers contra and journal cannot
          key a sales bill, and the heads it does use cannot be changed on the voucher. Only the
          three types whose heads the operator types — contra, journal and the expense report —
          can be classed; the entry screen enforces the class and the store refuses a voucher
          that claims it but posts outside it.
        </p>
        {voucherClasses.length === 0 ? (
          <p className="rounded-sm border border-dashed border-border p-3 text-sm text-muted-foreground">
            No classes yet. Until one exists every desk keys any head. Create one when an operator
            should be limited to receipts, contras or expenses — the amounts stay on the voucher.
          </p>
        ) : (
          <Table minWidth={820}>
            <THead>
              <Tr>
                <Th>Class</Th>
                <Th>Locks</Th>
                <Th align="right">Keyed under</Th>
                <Th align="right"> </Th>
              </Tr>
            </THead>
            {voucherClasses.map((klass) => {
              const used = voucherClassUsage(dataset, klass.id);
              return (
                <Tr key={klass.id}>
                  <Td>
                    <span className="font-medium">{klass.name}</span>
                    {klass.note ? (
                      <span className="block text-xs text-muted-foreground">{klass.note}</span>
                    ) : null}
                  </Td>
                  <Td>
                    <div className="space-y-0.5 font-mono text-xs">
                      {klass.lines.map((line) => (
                        <span key={line.voucherType} className="block">
                          {describeClassLine(line)}
                        </span>
                      ))}
                    </div>
                  </Td>
                  <Td align="right" mono>
                    {used}
                  </Td>
                  <Td align="right">
                    <div className="flex justify-end gap-1">
                      <Button variant="link" size="sm" onClick={() => openClass(klass)}>
                        <Pencil className="mr-1 size-3.5" aria-hidden />
                        Amend
                      </Button>
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => removeClass(klass)}
                        disabled={used > 0}
                      >
                        <Trash2 className="mr-1 size-3.5" aria-hidden />
                        Remove
                      </Button>
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </Table>
        )}
      </section>

      <Dialog
        open={classDraft !== null}
        onClose={closeClass}
        title={classDraft ? `Voucher class · ${classDraft.name.trim() || 'new'}` : 'Voucher class'}
        description="A class names a desk, the voucher types it may raise and the heads each type posts to. The amount is still keyed on the voucher; the class only decides who may key which entry."
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={closeClass}>
              Cancel
            </Button>
            <Button onClick={saveClass} disabled={!classDraft?.lines.length}>
              Save class
            </Button>
          </>
        }
      >
        {classDraft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Class name" htmlFor="class-name" className="w-full">
                <Input
                  id="class-name"
                  value={classDraft.name}
                  onChange={(event) =>
                    setClassDraft((draft) => (draft ? { ...draft, name: event.target.value } : draft))
                  }
                  placeholder="Cash counter"
                />
              </Field>
              <Field
                label="Who it is for (optional)"
                htmlFor="class-note"
                hint="shown beside the picker on the entry screen"
                className="w-full"
              >
                <Input
                  id="class-note"
                  value={classDraft.note ?? ''}
                  onChange={(event) =>
                    setClassDraft((draft) => (draft ? { ...draft, note: event.target.value } : draft))
                  }
                  placeholder="Shop assistant"
                />
              </Field>
            </div>

            <div className="space-y-2">
              {classDraft.lines.length === 0 ? (
                <p className="rounded-sm border border-dashed border-border p-3 text-sm text-muted-foreground">
                  Add a type below. A class with no type restricts nothing, so it cannot be saved.
                </p>
              ) : null}
              {classDraft.lines.map((line, index) => {
                const taken = new Set(
                  classDraft.lines
                    .filter((_, at) => at !== index)
                    .map((other) => other.voucherType),
                );
                return (
                  <div
                    key={index}
                    className="grid gap-2 rounded-sm border border-border p-2 sm:grid-cols-2 lg:grid-cols-4"
                  >
                    <Field label="Voucher type" htmlFor={`class-type-${index}`}>
                      <Select
                        id={`class-type-${index}`}
                        value={line.voucherType}
                        onChange={(event) =>
                          patchClassLine(index, {
                            voucherType: event.target.value as VoucherType,
                          })
                        }
                      >
                        {CLASS_TYPES.map((entry) => (
                          <option key={entry} value={entry} disabled={taken.has(entry)}>
                            {VOUCHER_META[entry].label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Debit head" htmlFor={`class-dr-${index}`}>
                      <Select
                        id={`class-dr-${index}`}
                        value={line.debitLedger}
                        onChange={(event) => patchClassLine(index, { debitLedger: event.target.value })}
                      >
                        <option value="">Choose a ledger…</option>
                        {ledgerNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Credit head" htmlFor={`class-cr-${index}`}>
                      <Select
                        id={`class-cr-${index}`}
                        value={line.creditLedger}
                        onChange={(event) => patchClassLine(index, { creditLedger: event.target.value })}
                      >
                        <option value="">Choose a ledger…</option>
                        {ledgerNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div className="flex items-end gap-1">
                      <Field label="Narration (optional)" htmlFor={`class-narration-${index}`} className="flex-1">
                        <Input
                          id={`class-narration-${index}`}
                          value={line.narration ?? ''}
                          onChange={(event) => patchClassLine(index, { narration: event.target.value })}
                        />
                      </Field>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Remove this type"
                        onClick={() => removeClassLine(index)}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
              <Button
                variant="secondary"
                size="sm"
                onClick={addClassLine}
                disabled={classDraft.lines.length >= CLASS_TYPES.length}
              >
                <Plus className="mr-1 size-4" aria-hidden />
                Add type
              </Button>
            </div>

            {classTried && draftErrors.length ? (
              <ul className="space-y-1 rounded-sm border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                {draftErrors.map((message) => (
                  <li key={message} className="flex items-start gap-2">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>{message}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={editing !== null}
        onClose={closeForm}
        title={editing ? `Default entry · ${VOUCHER_META[editing].label}` : 'Default entry'}
        description="The voucher screen opens on this pair and the operator overrides it on the document. No amount is stored here: a default that keyed money would post what nobody entered."
        footer={
          <>
            <Button variant="ghost" onClick={closeForm}>
              Cancel
            </Button>
            <Button onClick={save}>Save default</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field
            label="Debit ledger"
            htmlFor="default-debit"
            hint="the head that takes the entry — for a contra this is the account the money lands in"
            className="w-full"
          >
            <Select id="default-debit" value={debit} onChange={(event) => setDebit(event.target.value)}>
              <option value="">Choose a ledger…</option>
              {ledgerNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Credit ledger"
            htmlFor="default-credit"
            hint="the head that gives it up — for a contra, the account the money leaves"
            className="w-full"
          >
            <Select id="default-credit" value={credit} onChange={(event) => setCredit(event.target.value)}>
              <option value="">Choose a ledger…</option>
              {ledgerNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Narration (optional)"
            htmlFor="default-narration"
            hint="typed into the narration box on every new voucher of this type, and still editable there"
            className="w-full"
          >
            <Input
              id="default-narration"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Cash deposited into the bank"
            />
          </Field>
          {debit.trim() && debit.trim().toLowerCase() === credit.trim().toLowerCase() ? (
            <p className="flex items-center gap-2 rounded-sm border border-red-300 bg-red-50 p-2 text-sm text-red-900">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              One head cannot be both sides of an entry — the voucher would move nothing.
            </p>
          ) : null}
          {!dataset.defaults.some((entry) => entry.voucherType === editing) ? (
            <p className="text-sm text-muted-foreground">
              Nothing is stored for this type yet, so the screen opens on its standard
              {' '}
              {editing ? `${VOUCHER_META[editing].label.toLowerCase()} opening` : 'opening'}
              . Saving here changes what the next voucher of this type starts with; vouchers
              already posted are untouched.
            </p>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}
