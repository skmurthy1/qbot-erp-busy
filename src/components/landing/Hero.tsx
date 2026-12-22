import { ArrowRight } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';
import { cloudActive } from '@/lib/cloud';
import { VoucherCard } from './VoucherCard';
import { ShortcutChips } from './ShortcutChips';
import { PageLink } from './PageLink';

// On the hosted site a signed-in workspace is written to the database, so the hero may
// not claim the books live only in this browser. Running locally, that claim is true.
function storageClaim() {
  if (typeof window === 'undefined') return 'Data stays in your browser';
  const override = new URLSearchParams(window.location.search).get('cloud');
  return cloudActive(window.location.hostname, override)
    ? 'Saved to your cloud workspace'
    : 'Data stays in your browser';
}

export function Hero({ trialDays }: { trialDays: number }) {
  return (
    <section id="product" className="mx-auto max-w-[1180px] px-5 pb-16 pt-12 lg:pb-24 lg:pt-20">
      <div className="grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr] lg:gap-16">
        <div className="ledger-margin relative pl-4 md:pl-9">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary sm:text-[11px]">
            GST billing · Accounting · Returns
          </p>

          <h1 className="mt-4 font-serif text-[clamp(2.6rem,6vw,5.25rem)] leading-[1.02] tracking-[-0.025em]">
            A ledger your CA will{' '}
            <em className="italic text-primary">actually</em> sign off on.
          </h1>

          <p className="mt-5 max-w-[50ch] text-base leading-relaxed text-muted-foreground sm:text-lg">
            CloudBills is GST billing and accounting software for GST-registered businesses
            in India and the chartered accountants (CAs) who file their returns. Raise GST
            invoices with HSN codes and the right CGST, SGST or IGST split, post the day
            book on Tally-style function keys, reconcile GSTR-2B and prepare GSTR-1 in the
            portal&rsquo;s offline format &mdash; all in the browser.
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <a href="/#/erp/signup" className={buttonClasses({ size: 'lg', className: 'group' })}>
              Start the free trial
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </a>
            <PageLink
              href="/pricing"
              className={buttonClasses({ variant: 'secondary', size: 'lg' })}
            >
              See pricing
            </PageLink>
          </div>

          <div className="mt-7">
            <ShortcutChips />
          </div>

          <p className="mt-5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            No card required · {trialDays}-day trial · {storageClaim()}
          </p>
        </div>

        <VoucherCard className="w-full" />
      </div>
    </section>
  );
}
