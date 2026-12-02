import { useMemo, useRef, useState, isValidElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BookOpen, Check, ChevronRight, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { CLAIM_RULES } from '@/lib/marketing/claims';
import { cn } from '@/lib/cn';
import { DOCS, extractHeadings, headingId } from '@/marketing/docs';
import { useMarketing } from '@/state/marketing/MarketingProvider';
import { SectionHeader } from './primitives';

function textOf(value: ReactNode): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  if (isValidElement(value)) {
    return textOf((value.props as { children?: ReactNode }).children);
  }
  return '';
}

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-2 font-serif text-2xl leading-tight">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2
      id={headingId(textOf(children))}
      className="mt-7 scroll-mt-32 border-b border-border pb-1 font-serif text-lg leading-tight"
    >
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3
      id={headingId(textOf(children))}
      className="mt-5 scroll-mt-32 font-serif text-base leading-snug"
    >
      {children}
    </h3>
  ),
  h4: ({ children }) => <h4 className="mt-4 text-sm font-semibold">{children}</h4>,
  p: ({ children }) => <p className="my-2 text-sm leading-relaxed text-foreground/85">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 text-sm leading-relaxed">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed">{children}</ol>,
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-primary/30 pl-3 text-sm italic text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-5 border-border" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target={href?.startsWith('http') ? '_blank' : undefined}
      rel={href?.startsWith('http') ? 'noreferrer' : undefined}
      className="text-primary underline decoration-primary/30 underline-offset-4 hover:decoration-primary"
    >
      {children}
    </a>
  ),
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-sm border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">
      {children}
    </pre>
  ),
  code: ({ children, className }) =>
    className ? (
      <code className={cn('font-mono text-[11px]', className)}>{children}</code>
    ) : (
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[11px]">{children}</code>
    ),
  table: ({ children }) => (
    <div className="my-3 w-full overflow-x-auto rounded-sm border border-border">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-muted/50 text-left">{children}</thead>,
  th: ({ children }) => (
    <th className="whitespace-nowrap border-b border-border px-2.5 py-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-b border-border/70 px-2.5 py-1.5 align-top">{children}</td>,
  tr: ({ children }) => <tr className="even:bg-muted/20">{children}</tr>,
  input: ({ checked }) => (
    <input
      type="checkbox"
      checked={Boolean(checked)}
      readOnly
      className="mr-1 size-3 accent-[var(--color-primary)]"
    />
  ),
};

const PILLAR_CARDS = [
  {
    name: 'One entry balanced books',
    description: 'Record the sale once and keep the ledger balanced without a second register.',
  },
  {
    name: 'Clean output for CA',
    description: 'Registers, control totals and a netted summary a CA can work from.',
  },
  {
    name: 'Migration and trust',
    description: 'Bring a BUSY-style .DAT export in and verify balances before switching.',
  },
  {
    name: 'Follow-through on receivables',
    description: 'See what is due and send a reviewed, click-to-send reminder.',
  },
] as const;

export default function MarketingStrategy() {
  const { state, dispatch } = useMarketing();
  const [docId, setDocId] = useState(DOCS[0]?.id ?? '');
  const [railTab, setRailTab] = useState<'documents' | 'sections' | 'blockers'>('documents');
  const contentRef = useRef<HTMLDivElement>(null);

  const doc = DOCS.find((item) => item.id === docId) ?? DOCS[0];
  const headings = useMemo(() => extractHeadings(doc?.body ?? ''), [doc?.body]);
  const openBlockers = state.blockers.filter((blocker) => !blocker.done).length;
  const hardRules = CLAIM_RULES.filter((rule) => rule.severity === 'hard');
  const softRules = CLAIM_RULES.filter((rule) => rule.severity === 'soft');

  if (!doc) {
    return (
      <p className="rounded-sm border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
        The strategy library is not bundled in this build. Add the launch-kit files under
        marketing/ and enable VITE_MARKETING_STUDIO to load it.
      </p>
    );
  }

  const jump = (id: string) => {
    const element = document.getElementById(id);
    if (!element) return;
    const top = element.getBoundingClientRect().top + window.scrollY - 140;
    window.scrollTo({ top, behavior: 'smooth' });
  };

  const selectDoc = (id: string) => {
    setDocId(id);
    const top = contentRef.current?.getBoundingClientRect().top ?? 0;
    window.scrollTo({ top: Math.max(0, top + window.scrollY - 150), behavior: 'smooth' });
  };

  const rail = (
    <div className="space-y-3">
      <div className="lg:hidden">
        <Tabs
          items={[
            { id: 'documents', label: 'Documents' },
            { id: 'sections', label: 'Sections' },
            { id: 'blockers', label: 'Blockers', count: openBlockers },
          ]}
          value={railTab}
          onChange={(id) => setRailTab(id as typeof railTab)}
          ariaLabel="Strategy rail"
        />
      </div>

      <div className={cn(railTab === 'documents' ? 'block' : 'hidden lg:block')}>
        <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
          Documents
        </p>
        <nav className="space-y-0.5" aria-label="Strategy documents">
          {DOCS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => selectDoc(item.id)}
              aria-current={item.id === doc.id ? 'page' : undefined}
              className={cn(
                'flex w-full items-start gap-2 rounded-sm border-l-2 px-2 py-1.5 text-left text-xs transition-colors',
                item.id === doc.id
                  ? 'border-primary bg-muted/60 font-medium text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground',
              )}
            >
              <BookOpen className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0">
                <span className="block truncate">{item.title}</span>
                <span className="block font-mono text-[8px] uppercase tracking-[0.1em] text-muted-foreground">
                  {item.eyebrow}
                </span>
              </span>
            </button>
          ))}
        </nav>

        <div className="mt-4 border-t border-border pt-3">
          <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
            On this page
          </p>
          <nav className="max-h-[280px] space-y-0.5 overflow-y-auto pr-1" aria-label="Document sections">
            {headings.map((heading) => (
              <button
                key={`${heading.id}-${heading.text}`}
                type="button"
                onClick={() => jump(heading.id)}
                className={cn(
                  'flex w-full items-start gap-1 rounded-sm px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground',
                  heading.level === 3 && 'pl-3 text-[10px]',
                )}
              >
                <ChevronRight className="mt-0.5 size-3 shrink-0" />
                <span className="truncate">{heading.text}</span>
              </button>
            ))}
          </nav>
        </div>
      </div>

      <div className={cn(railTab === 'sections' ? 'block lg:hidden' : 'hidden')}>
        <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
          Jump to section
        </p>
        <div className="space-y-0.5">
          {headings.map((heading) => (
            <button
              key={`mobile-${heading.id}-${heading.text}`}
              type="button"
              onClick={() => jump(heading.id)}
              className="flex w-full items-start gap-1 rounded-sm px-1.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/40 hover:text-foreground"
            >
              <ChevronRight className="mt-0.5 size-3.5 shrink-0" />
              <span>{heading.text}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={cn(railTab === 'blockers' ? 'block lg:hidden' : 'hidden')}>
        <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
          Inputs to confirm
        </p>
        <BlockerList />
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        eyebrow="Read-only library"
        title="Strategy, guardrails and open inputs"
        description="The nine launch documents plus the overview, rendered from the workspace. The claims register and [CONFIRM] list are the source of truth."
        actions={
          <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
            {DOCS.length} documents · {headings.length} sections
          </span>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {PILLAR_CARDS.map((card) => (
          <article key={card.name} className="rounded-sm border border-border bg-card px-3.5 py-3">
            <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-primary">Pillar</p>
            <h3 className="mt-1 font-serif text-sm leading-snug">{card.name}</h3>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{card.description}</p>
          </article>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-[132px] lg:self-start">
          <div className="rounded-sm border border-border bg-card px-2.5 py-3">{rail}</div>
          <div className="mt-3 hidden rounded-sm border border-border bg-card px-3 py-3 lg:block">
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              Blockers
            </p>
            <p className="mt-1 text-xs">
              {openBlockers} of {state.blockers.length} still open
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-sm bg-muted">
              <div
                className="h-full bg-brand-amber"
                style={{
                  width: `${Math.round(((state.blockers.length - openBlockers) / state.blockers.length) * 100)}%`,
                }}
              />
            </div>
            <div className="mt-2">
              <BlockerList compact />
            </div>
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          <section className="rounded-sm border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                    {doc.eyebrow} · {doc.file}
                  </p>
                  <h2 ref={contentRef} className="mt-1 font-serif text-xl leading-tight">
                    {doc.title}
                  </h2>
                </div>
                <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                  Read-only · source in /marketing
                </p>
              </div>
            </div>
            <div className="max-h-none px-4 py-4 sm:px-6">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {doc.body}
              </ReactMarkdown>
            </div>
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Claims register
                </p>
                <h2 className="mt-0.5 font-serif text-lg">X-01 to X-17</h2>
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-destructive">
                <ShieldAlert className="size-3.5" />
                {hardRules.length} hard · {softRules.length} soft
              </span>
            </div>
            <div className="grid gap-4 px-4 py-3 sm:grid-cols-2">
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-destructive">
                  Blocks approval, schedule and publish
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {hardRules.map((rule) => (
                    <li key={rule.id} className="text-[11px] leading-relaxed">
                      <span className="font-mono text-[10px] text-muted-foreground">{rule.id}</span>{' '}
                      {rule.label}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-brand-amber">
                  Review notes
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {softRules.map((rule) => (
                    <li key={rule.id} className="text-[11px] leading-relaxed">
                      <span className="font-mono text-[10px] text-muted-foreground">{rule.id}</span>{' '}
                      {rule.label}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                  The composer lint is a writing aid, not legal advice. The register in
                  09-claims-and-compliance.md governs.
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Launch inputs
                </p>
                <h2 className="mt-0.5 font-serif text-lg">[CONFIRM] checklist</h2>
              </div>
              <p className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {state.blockers.length - openBlockers}/{state.blockers.length} checked
              </p>
            </div>
            <div className="px-4 py-3">
              <BlockerList />
            </div>
            <p className="border-t border-border px-4 py-2.5 text-[11px] text-muted-foreground">
              Checking these does not publish anything. It is a local note of what still blocks a
              live launch.
            </p>
          </section>

          <div className="flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => selectDoc(DOCS[0].id)}
            >
              Back to the overview
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  function BlockerList({ compact = false }: { compact?: boolean }) {
    return (
      <ul className={cn('space-y-1.5', compact && 'max-h-[260px] overflow-y-auto pr-1')}>
        {state.blockers.map((blocker) => (
          <li key={blocker.id}>
            <button
              type="button"
              onClick={() => dispatch({ type: 'blocker/toggle', id: blocker.id })}
              aria-pressed={blocker.done}
              className="flex w-full items-start gap-2 rounded-sm px-1 py-1 text-left text-[11px] leading-relaxed transition-colors hover:bg-muted/40"
            >
              <span
                className={cn(
                  'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm border',
                  blocker.done
                    ? 'border-brand-green bg-brand-green text-primary-foreground'
                    : 'border-border bg-card text-transparent',
                )}
                aria-hidden
              >
                <Check className="size-3" />
              </span>
              <span className={blocker.done ? 'text-muted-foreground line-through' : undefined}>
                {blocker.label}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
}
