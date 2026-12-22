import { ArrowRight, BookOpenCheck, Keyboard, Pause, Play, ReceiptText, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';

type ChapterId = 'shortcuts' | 'gst' | 'ledgers' | 'reports';

interface Chapter {
  id: ChapterId;
  title: string;
  kicker: string;
  seconds: number;
  captions: string[];
}

const CHAPTERS: Chapter[] = [
  {
    id: 'shortcuts',
    title: 'Keyboard-first voucher entry',
    kicker: 'F8 SALES · F9 PURCHASE · F5 PAYMENT · F6 RECEIPT',
    seconds: 10,
    captions: [
      'Press F8 anywhere in the workspace and a sales voucher opens.',
      'F9 flips to purchase, F5 and F6 switch to payment and receipt.',
      'F2 jumps to the voucher date; Alt+G opens Go To and Alt+F2 sets the period.',
      'Ctrl+A accepts and posts without touching the mouse.',
    ],
  },
  {
    id: 'gst',
    title: 'The GST split, computed live',
    kicker: 'CGST 9% · SGST 9% · IGST 18%',
    seconds: 10,
    captions: [
      'Enter the taxable value on each voucher line.',
      'Same state supply: CGST and SGST at half the rate each.',
      'Different state supply: the full rate posts as IGST.',
      'Totals, tax ledgers and rounding stay in balance.',
    ],
  },
  {
    id: 'ledgers',
    title: 'The ledger posts itself',
    kicker: 'DEBTOR Dr · SALES Cr · GST Cr',
    seconds: 9,
    captions: [
      'Accepting the voucher writes both sides of the entry.',
      'The debtor is debited with the invoice total.',
      'Sales and output-tax ledgers are credited with their share.',
      'Debits and credits always agree — the books cannot drift.',
    ],
  },
  {
    id: 'reports',
    title: 'Day book to GST return',
    kicker: 'DAY BOOK · GST SUMMARY · P&L',
    seconds: 10,
    captions: [
      'Every posted voucher lands in the day book with its totals.',
      'The GST summary nets output tax against input credit.',
      'Sales and purchase registers export as CSV for your CA.',
      'Profit & loss reads from the same ledger — no re-keying.',
    ],
  },
];

const TOTAL_SECONDS = CHAPTERS.reduce((sum, chapter) => sum + chapter.seconds, 0);

const KEY_CHIPS = [
  { key: 'F8', label: 'Sales' },
  { key: 'F9', label: 'Purchase' },
  { key: 'F5', label: 'Payment' },
  { key: 'F6', label: 'Receipt' },
  { key: 'F2', label: 'Date' },
  { key: 'Alt+G', label: 'Go to' },
  { key: 'Ctrl+A', label: 'Accept' },
];

const GST_ROWS = [
  { name: 'Cotton shirts · 12 pcs', taxable: '18,000.00' },
  { name: 'Denim jeans · 8 pcs', taxable: '14,500.00' },
  { name: 'Fabric rolls · 20 m', taxable: '8,000.00' },
];

const LEDGER_ROWS = [
  { ledger: 'Mehta Garments · Debtor', side: 'Dr', amount: '47,790.00' },
  { ledger: 'Sales · Domestic', side: 'Cr', amount: '40,500.00' },
  { ledger: 'Output CGST 9%', side: 'Cr', amount: '3,645.00' },
  { ledger: 'Output SGST 9%', side: 'Cr', amount: '3,645.00' },
];

const DAYBOOK_ROWS = [
  { number: 'SAL/2026-27/0042', party: 'Mehta Garments', total: '47,790' },
  { number: 'SAL/2026-27/0041', party: 'Retail counter', total: '12,980' },
  { number: 'PUR/2026-27/0018', party: 'Kiran Textiles', total: '23,600' },
];

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

function chapterAt(elapsed: number): { chapter: Chapter; index: number; progress: number } {
  let remaining = elapsed;
  for (let index = 0; index < CHAPTERS.length; index += 1) {
    const chapter = CHAPTERS[index];
    if (remaining < chapter.seconds || index === CHAPTERS.length - 1) {
      return { chapter, index, progress: Math.min(1, remaining / chapter.seconds) };
    }
    remaining -= chapter.seconds;
  }
  return { chapter: CHAPTERS[0], index: 0, progress: 0 };
}

export function DemoVideoSection({ showHeading = true }: { showHeading?: boolean }) {
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setElapsed((current) => {
        const next = current + 0.1;
        if (next >= TOTAL_SECONDS) {
          setPlaying(false);
          return TOTAL_SECONDS;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing]);

  const { chapter, index, progress } = chapterAt(elapsed);
  const step = Math.min(chapter.captions.length - 1, Math.floor(progress * chapter.captions.length));
  const finished = elapsed >= TOTAL_SECONDS;

  const jumpTo = (chapterIndex: number) => {
    const start = CHAPTERS.slice(0, chapterIndex).reduce((sum, entry) => sum + entry.seconds, 0);
    setElapsed(start);
    setPlaying(true);
  };

  const toggle = () => {
    if (finished) {
      setElapsed(0);
      setPlaying(true);
      return;
    }
    setPlaying((current) => !current);
  };

  return (
    <section id="demo" className="border-t border-border">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        {showHeading ? (
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="max-w-2xl">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
                Product tour · interactive
              </p>
              <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
                Watch the ledger post itself.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
                A short walkthrough of the two things that decide whether a day book
                survives contact with a real practice: Tally-style shortcuts and the GST
                split. Press play, or jump to a chapter.
              </p>
            </div>
            <a href="/#/erp/signup" className="group inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              Start the free trial
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </a>
          </div>
        ) : null}

        <div
          className={cn(
            'overflow-hidden rounded-sm border border-border bg-card shadow-sm',
            showHeading && 'mt-10',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-primary px-4 py-2 text-primary-foreground">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em]">
              CloudBills · GST billing walkthrough
            </p>
            <p className="font-mono text-[10px] tabular-nums text-primary-foreground/75">
              CHAPTER {index + 1} / {CHAPTERS.length} · {formatClock(elapsed)} / {formatClock(TOTAL_SECONDS)}
            </p>
          </div>

          <div className="grid lg:grid-cols-[1.5fr_1fr]">
            <div className="border-b border-border p-4 sm:p-5 lg:border-b-0 lg:border-r">
              <div className="relative min-h-[320px] overflow-hidden rounded-sm border border-border bg-background">
                <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-2">
                  <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                    {chapter.kicker}
                  </p>
                  <span className="font-mono text-[9px] tabular-nums text-muted-foreground">
                    {chapter.id.toUpperCase()}
                  </span>
                </div>

                <div className="p-4 sm:p-5">
                  {chapter.id === 'shortcuts' ? <ShortcutStage step={step} /> : null}
                  {chapter.id === 'gst' ? <GstStage step={step} /> : null}
                  {chapter.id === 'ledgers' ? <LedgerStage step={step} /> : null}
                  {chapter.id === 'reports' ? <ReportsStage step={step} /> : null}
                </div>

                <div className="flex items-start gap-2 border-t border-border bg-card px-4 py-3">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand-red" aria-hidden />
                  <p aria-live="polite" className="text-xs leading-relaxed text-foreground/80">
                    {chapter.captions[step]}
                  </p>
                </div>

                {!playing && elapsed === 0 ? (
                  <button
                    type="button"
                    onClick={toggle}
                    className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/82 backdrop-blur-[1px]"
                    aria-label={`Play the ${formatClock(TOTAL_SECONDS)} tour`}
                  >
                    <span className="flex size-14 items-center justify-center rounded-sm bg-primary text-primary-foreground shadow-md">
                      <Play className="size-5" />
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-foreground/70">
                      Play the {formatClock(TOTAL_SECONDS)} tour
                    </span>
                  </button>
                ) : null}
              </div>

              <div className="mt-3 flex items-center gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={toggle}
                  aria-label={playing ? 'Pause the tour' : finished ? 'Replay the tour' : 'Play the tour'}
                >
                  {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  {playing ? 'Pause' : finished ? 'Replay' : 'Play'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setElapsed(0);
                    setPlaying(false);
                  }}
                  aria-label="Restart the tour"
                >
                  <RotateCcw className="size-3.5" />
                  Restart
                </Button>

                <div className="flex flex-1 items-center gap-1" aria-hidden>
                  {CHAPTERS.map((entry, entryIndex) => {
                    const start = CHAPTERS.slice(0, entryIndex).reduce((sum, item) => sum + item.seconds, 0);
                    const fill =
                      entryIndex < index
                        ? 1
                        : entryIndex === index
                          ? Math.min(1, Math.max(0, (elapsed - start) / entry.seconds))
                          : 0;
                    return (
                      <span key={entry.id} className="h-0.5 flex-1 rounded-sm bg-border">
                        <span
                          className="block h-full rounded-sm bg-primary transition-[width] duration-100"
                          style={{ width: `${fill * 100}%` }}
                        />
                      </span>
                    );
                  })}
                </div>
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {formatClock(elapsed)}
                </span>
              </div>
            </div>

            <div className="p-4 sm:p-5">
              <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground">
                Chapters
              </p>
              <ol className="mt-3 space-y-1">
                {CHAPTERS.map((entry, entryIndex) => {
                  const active = entryIndex === index;
                  const Icon =
                    entry.id === 'shortcuts'
                      ? Keyboard
                      : entry.id === 'gst'
                        ? ReceiptText
                        : entry.id === 'ledgers'
                          ? BookOpenCheck
                          : ReceiptText;
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        onClick={() => jumpTo(entryIndex)}
                        aria-current={active ? 'true' : undefined}
                        className={cn(
                          'group flex w-full items-start gap-3 rounded-sm border px-3 py-2.5 text-left transition-colors',
                          active
                            ? 'border-primary/35 bg-muted/50'
                            : 'border-transparent hover:border-border hover:bg-muted/30',
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 font-mono text-[10px] tabular-nums',
                            active ? 'text-primary' : 'text-muted-foreground',
                          )}
                        >
                          {String(entryIndex + 1).padStart(2, '0')}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <Icon
                              className={cn('size-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')}
                              aria-hidden
                            />
                            <span className="text-xs font-medium leading-tight">{entry.title}</span>
                          </span>
                          <span className="mt-1 block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                            {formatClock(entry.seconds)} · {entry.kicker}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>

              <div className="mt-4 rounded-sm border border-border bg-muted/40 px-3 py-2.5">
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Prefer the real thing? The free trial workspace runs the same shortcuts
                  against sample vouchers — no card needed.
                </p>
                <a
                  href="/#/erp/signup"
                  className="mt-2 inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.14em] text-primary hover:underline"
                >
                  Start the free trial
                  <ArrowRight className="size-3" />
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function chipState(chip: string, step: number): boolean {
  if (step === 0) return chip === 'F8';
  if (step === 1) return chip === 'F9' || chip === 'F5' || chip === 'F6';
  if (step === 2) return chip === 'F2' || chip === 'Alt+G';
  return chip === 'Ctrl+A';
}

function ShortcutStage({ step }: { step: number }) {
  return (
    <div>
      <div className="flex flex-wrap gap-1.5" aria-hidden>
        {KEY_CHIPS.map((chip) => {
          const active = chipState(chip.key, step);
          return (
            <span
              key={chip.key}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-1.5 transition-colors',
                active
                  ? 'border-primary/40 bg-primary text-primary-foreground'
                  : 'border-border bg-card text-foreground/75',
              )}
            >
              <kbd className="font-mono text-[10px] font-medium">{chip.key}</kbd>
              <span className="font-mono text-[9px] uppercase tracking-[0.1em] opacity-80">{chip.label}</span>
            </span>
          );
        })}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: 'Voucher opens', value: 'Sales · F8' },
          { label: 'Date field', value: 'F2 / Alt+G' },
          { label: 'Accept & post', value: 'Ctrl+A' },
          { label: 'No mouse', value: '0 clicks' },
        ].map((cell) => (
          <div key={cell.label} className="rounded-sm border border-border bg-card/70 px-2.5 py-2">
            <p className="font-mono text-[8px] uppercase tracking-[0.14em] text-muted-foreground">{cell.label}</p>
            <p className="mt-1 font-mono text-[11px] tabular-nums">{cell.value}</p>
          </div>
        ))}
      </div>

      <p className="mt-3 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
        Same muscle memory as Tally · voucher types on function keys
      </p>
    </div>
  );
}

function GstStage({ step }: { step: number }) {
  const showCgst = step >= 1;
  const showSgst = step >= 2;
  const showTotal = step >= 3;
  return (
    <div>
      <div className="flex items-center justify-between border-b border-border pb-2">
        <p className="font-serif text-sm">SALES VOUCHER · CB/2026-27/0042</p>
        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">27 · Maharashtra</span>
      </div>
      <table className="mt-2 w-full text-left">
        <thead>
          <tr className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground">
            <th className="py-1 font-normal">Line</th>
            <th className="py-1 text-right font-normal">Taxable</th>
            <th className={cn('py-1 text-right font-normal', !showCgst && 'opacity-0')}>CGST</th>
            <th className={cn('py-1 text-right font-normal', !showSgst && 'opacity-0')}>SGST</th>
          </tr>
        </thead>
        <tbody>
          {GST_ROWS.map((row) => (
            <tr key={row.name} className="border-t border-border/60">
              <td className="py-1.5 text-[11px]">{row.name}</td>
              <td className="py-1.5 text-right font-mono text-[11px] tabular-nums">{row.taxable}</td>
              <td className={cn('py-1.5 text-right font-mono text-[11px] tabular-nums transition-opacity', !showCgst && 'opacity-0')}>9%</td>
              <td className={cn('py-1.5 text-right font-mono text-[11px] tabular-nums transition-opacity', !showSgst && 'opacity-0')}>9%</td>
            </tr>
          ))}
          <tr className="border-t border-border bg-highlight/70">
            <td className="py-2 font-medium text-[11px]">Total · incl. GST</td>
            <td className="py-2 text-right font-mono text-[11px] tabular-nums">40,500.00</td>
            <td className={cn('py-2 text-right font-mono text-[11px] tabular-nums transition-opacity', !showCgst && 'opacity-0')}>3,645.00</td>
            <td className={cn('py-2 text-right font-mono text-[11px] tabular-nums transition-opacity', !showSgst && 'opacity-0')}>3,645.00</td>
          </tr>
        </tbody>
      </table>
      <div
        className={cn(
          'mt-2 flex items-center justify-between rounded-sm border border-primary/25 bg-primary px-3 py-2 text-primary-foreground transition-opacity',
          showTotal ? 'opacity-100' : 'opacity-0',
        )}
      >
        <span className="font-mono text-[9px] uppercase tracking-[0.14em]">Voucher total</span>
        <span className="font-mono text-sm tabular-nums">47,790.00</span>
      </div>
      <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
        Inter-state? The same 18% posts as IGST · no manual split
      </p>
    </div>
  );
}

function LedgerStage({ step }: { step: number }) {
  const visible = Math.min(LEDGER_ROWS.length, step + 1);
  return (
    <div>
      <div className="flex items-center justify-between border-b border-border pb-2">
        <p className="font-serif text-sm">Ledger postings</p>
        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">Double entry</span>
      </div>
      <table className="mt-2 w-full text-left">
        <thead>
          <tr className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground">
            <th className="py-1 font-normal">Ledger</th>
            <th className="py-1 font-normal">Side</th>
            <th className="py-1 text-right font-normal">Amount</th>
          </tr>
        </thead>
        <tbody>
          {LEDGER_ROWS.map((row, rowIndex) => (
            <tr
              key={row.ledger}
              className={cn(
                'border-t border-border/60 transition-opacity',
                rowIndex < visible ? 'opacity-100' : 'opacity-25',
              )}
            >
              <td className="py-1.5 text-[11px]">{row.ledger}</td>
              <td className="py-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">{row.side}</td>
              <td className="py-1.5 text-right font-mono text-[11px] tabular-nums">{row.amount}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex items-center justify-between rounded-sm border border-border bg-muted/40 px-3 py-2">
        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">Dr = Cr</span>
        <span className="font-mono text-[11px] tabular-nums text-brand-green">47,790.00 = 47,790.00</span>
      </div>
    </div>
  );
}

function ReportsStage({ step }: { step: number }) {
  return (
    <div>
      <div className="flex items-center justify-between border-b border-border pb-2">
        <p className="font-serif text-sm">Day book · 16 Nov 2026</p>
        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">Posted</span>
      </div>
      <table className="mt-2 w-full text-left">
        <thead>
          <tr className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground">
            <th className="py-1 font-normal">Voucher</th>
            <th className="py-1 font-normal">Party</th>
            <th className="py-1 text-right font-normal">Total</th>
          </tr>
        </thead>
        <tbody>
          {DAYBOOK_ROWS.map((row) => (
            <tr key={row.number} className="border-t border-border/60">
              <td className="py-1.5 font-mono text-[10px]">{row.number}</td>
              <td className="py-1.5 text-[11px]">{row.party}</td>
              <td className="py-1.5 text-right font-mono text-[11px] tabular-nums">{row.total}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div
        className={cn(
          'mt-3 grid grid-cols-3 gap-2 transition-opacity',
          step >= 1 ? 'opacity-100' : 'opacity-25',
        )}
      >
        {[
          { label: 'Output tax', value: '7,290' },
          { label: 'Input credit', value: '2,640' },
          { label: 'Net GST', value: '4,650' },
        ].map((cell) => (
          <div key={cell.label} className="rounded-sm border border-border bg-card/70 px-2.5 py-2">
            <p className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground">{cell.label}</p>
            <p className="mt-1 font-mono text-[12px] tabular-nums">{cell.value}</p>
          </div>
        ))}
      </div>

      <p
        className={cn(
          'mt-2 font-mono text-[9px] uppercase tracking-[0.14em] transition-opacity',
          step >= 2 ? 'text-primary opacity-100' : 'text-muted-foreground opacity-25',
        )}
      >
        Registers export as CSV · GST summary ready for the return
      </p>
    </div>
  );
}
