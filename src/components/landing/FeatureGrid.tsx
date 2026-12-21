import {
  BarChart3,
  BookOpen,
  DatabaseBackup,
  Keyboard,
  MessageCircle,
  ReceiptText,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { cn } from '@/lib/cn';

const FEATURES = [
  {
    id: 'shortcuts',
    icon: Keyboard,
    title: 'Tally-style shortcut keys',
    copy: 'Ten voucher types on function keys, F3 switches company, Alt+F2 sets the period, Alt+G jumps anywhere.',
    metric: 'F8 sales → Alt+F9 challan',
  },
  {
    id: 'gst',
    icon: ReceiptText,
    title: 'GST-ready stock vouchers',
    copy: 'CGST and SGST intra-state, IGST across states, HSN and GST rate on every stock or service line.',
    metric: 'CGST 9% · SGST 9%',
  },
  {
    id: 'masters',
    icon: BookOpen,
    title: 'Masters, orders & ledgers',
    copy: 'Ledger and stock masters, quotations and challans, plus a day book that posts Dr / Cr in a single step.',
    metric: 'Inventory + orders',
  },
  {
    id: 'returns',
    icon: BarChart3,
    title: 'GST returns & statements',
    copy: 'GSTR-1 JSON for the GST portal\u2019s offline utility, GSTR-3B working and GSTR-2B reconciliation, then trial balance, P&L, balance sheet and ratios.',
    metric: 'Returns + statements',
  },
  {
    id: 'busy',
    icon: DatabaseBackup,
    title: 'BUSY .DAT migration',
    copy: 'Import a BUSY-style .DAT export with legacy field mapping, or take a JSON backup of your books.',
    metric: 'Legacy data in',
  },
  {
    id: 'audit',
    icon: ShieldCheck,
    title: 'MCA Rule 3-aligned audit trail',
    copy: 'Dated entries, an immutable activity trail and CSV or JSON records for company audits.',
    metric: 'Audit-ready exports',
  },
  {
    id: 'whatsapp',
    icon: MessageCircle,
    title: 'WhatsApp payment reminders',
    copy: 'Due-date rules with UPI payment links, sent to the registered mobile.',
    metric: '3 due-date rules',
  },
  {
    id: 'subscription',
    icon: SlidersHorizontal,
    title: 'Subscription control',
    copy: 'Plans, trials, invoices and manual renewals handled from one uncluttered desk.',
    metric: 'Monthly · yearly',
  },
];

export function FeatureGrid({ showHeading = true }: { showHeading?: boolean }) {
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        {showHeading ? (
          <div className="max-w-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Built for the ledger
            </p>
            <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
              Everything the day book touches, in one place.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              No modules to bolt on. The voucher, the ledger, the tax split and the
              renewal sit on the same page.
            </p>
          </div>
        ) : null}

        <div
          className={cn(
            'grid border-l border-t border-border md:grid-cols-2',
            showHeading && 'mt-10',
          )}
        >
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <article
                key={feature.id}
                id={feature.id}
                className="scroll-mt-20 border-b border-r border-border bg-card/50 p-6 transition-colors hover:bg-card"
              >
                <Icon className="size-5 text-primary" strokeWidth={1.6} aria-hidden />
                <h3 className="mt-4 font-serif text-lg leading-snug">{feature.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {feature.copy}
                </p>
                <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-foreground/60">
                  {feature.metric}
                </p>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
