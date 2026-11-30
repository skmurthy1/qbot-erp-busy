import { Dialog } from '@/components/ui/Dialog';
import { cn } from '@/lib/cn';
import {
  SHORTCUT_GROUPS,
  TALLY_KEY_AUDIT,
  TALLY_MODULE_GAPS,
  type TallyKeyStatus,
} from '@/lib/constants';

const STATUS_META: Record<TallyKeyStatus, { label: string; className: string }> = {
  implemented: {
    label: 'Live',
    className: 'border-brand-green/40 bg-brand-green/10 text-brand-green',
  },
  demo: {
    label: 'Demo',
    className: 'border-brand-amber/40 bg-brand-amber/10 text-brand-amber',
  },
  'not-applicable': {
    label: 'Not here',
    className: 'border-border bg-muted text-muted-foreground',
  },
};

export function ShortcutHelpDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const live = TALLY_KEY_AUDIT.filter((item) => item.status === 'implemented').length;
  const demo = TALLY_KEY_AUDIT.filter((item) => item.status === 'demo').length;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Tally keyboard shortcuts"
      description="Function keys work anywhere; Alt and ? shortcuts pause while you type in a field. The coverage table below is the honest audit for this demo."
      size="lg"
    >
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="rounded-sm border border-border bg-card">
              <h3 className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                {group.title}
              </h3>
              <dl className="divide-y divide-border">
                {group.items.map((item) => (
                  <div key={`${group.title}-${item.key}`} className="flex items-center justify-between gap-4 px-3 py-1.5">
                    <dt className="text-xs text-muted-foreground">{item.label}</dt>
                    <dd>
                      <kbd className="rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                        {item.key}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Tally key coverage
            </h3>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {live} live · {demo} demo equivalents · {TALLY_KEY_AUDIT.length} checked
            </p>
          </div>
          <div className="mt-2 max-h-72 overflow-y-auto rounded-sm border border-border">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-muted">
                <tr>
                  <th className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    Key
                  </th>
                  <th className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    Tally action
                  </th>
                  <th className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    Status
                  </th>
                  <th className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                    Notes
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {TALLY_KEY_AUDIT.map((item) => {
                  const status = STATUS_META[item.status];
                  return (
                    <tr key={item.key}>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        <kbd className="rounded-sm border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]">
                          {item.key}
                        </kbd>
                      </td>
                      <td className="px-3 py-1.5 text-xs">{item.action}</td>
                      <td className="px-3 py-1.5">
                        <span
                          className={cn(
                            'inline-flex rounded-sm border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em]',
                            status.className,
                          )}
                        >
                          {status.label}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-[11px] text-muted-foreground">
                        {item.note ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-sm border border-brand-amber/30 bg-brand-amber/[0.06] px-3 py-2.5">
          <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-brand-amber">
            Tally modules this demo does not simulate
          </h3>
          <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
            {TALLY_MODULE_GAPS.map((gap) => (
              <li key={gap} className="flex gap-2">
                <span aria-hidden className="text-brand-amber">·</span>
                <span>{gap}</span>
              </li>
            ))}
          </ul>
        </section>

        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          Press F1 or ? anywhere in the workspace to reopen this card
        </p>
      </div>
    </Dialog>
  );
}
