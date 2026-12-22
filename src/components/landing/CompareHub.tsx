import { ArrowRight, Check } from 'lucide-react';
import { COMPARE_FAQS, COMPARE_RIVALS } from '@/lib/compare';
import { CtaBand } from './CtaBand';
import { FaqSection } from './FaqSection';
import { PageLink } from './PageLink';
import { SitePageIntro } from './SitePageIntro';

const RULES = [
  'Every price says where it came from and the date it was checked \u2014 vendor pricing pages read on 21 December 2026, or third-party guides where a vendor page could not be read.',
  'Every comparison has a \u201cwhere the other product is the better choice\u201d section, because it usually is for someone.',
  'No invented testimonials, customer counts, ratings or awards \u2014 only product facts you can check in the product tour.',
  'Where a rival does something CloudBills does not (direct GST-portal upload, e-invoice generation, offline desktop working), the page says so.',
];

export function CompareHub() {
  return (
    <>
      <SitePageIntro
        kicker="Compare"
        title="How CloudBills stacks up against the alternatives."
        lede="Honest side-by-sides with TallyPrime, BUSY, Zoho Books, Vyapar and myBillBook: what each does, where the other product is the better choice, what three years really cost, and how to move your books across."
      />

      <section aria-label="Comparisons" className="border-b border-border">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <ul className="grid gap-px overflow-hidden rounded-sm border border-border bg-border">
            {COMPARE_RIVALS.map((rival, index) => (
              <li key={rival.slug}>
                <PageLink
                  href={`/compare/${rival.slug}`}
                  className="group grid gap-4 bg-card p-6 transition-colors hover:bg-muted/40 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_auto] lg:items-center lg:gap-8 lg:px-8"
                >
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
                      {String(index + 1).padStart(2, '0')} · vs {rival.vendor}
                    </p>
                    <h2 className="mt-2 font-serif text-2xl leading-tight">
                      CloudBills vs {rival.name}
                    </h2>
                    <p className="mt-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
                      {rival.entryPrice}
                    </p>
                  </div>
                  <p className="max-w-[58ch] text-sm leading-relaxed text-muted-foreground">
                    {rival.summary}
                  </p>
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-primary">
                    Read the comparison
                    <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </PageLink>
              </li>
            ))}
          </ul>

          <div className="mt-12 max-w-3xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              How we write these comparisons
            </p>
            <h2 className="mt-3 font-serif text-2xl leading-tight sm:text-3xl">
              Written so you can trust them even when they don’t flatter us.
            </h2>
            <ul className="mt-6 space-y-3">
              {RULES.map((rule) => (
                <li key={rule} className="flex gap-3 text-sm leading-relaxed text-muted-foreground">
                  <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                  <span>{rule}</span>
                </li>
              ))}
            </ul>
            <p className="mt-6 text-sm leading-relaxed text-muted-foreground">
              Want the short version?{' '}
              <PageLink href="/pricing" className="font-medium text-primary hover:underline">
                CloudBills pricing
              </PageLink>{' '}
              is Individual at ₹4,000 a year or ₹500 a month, and CA Firm at
              ₹20,000 a year or ₹2,000 a month, plus GST where applicable, with a
              7-day free trial.
            </p>
          </div>
        </div>
      </section>

      <FaqSection
        items={COMPARE_FAQS}
        kicker="FAQ"
        heading="About these comparisons."
        lede="Who writes them, how prices are checked and what CloudBills deliberately does not do."
        id="compare-faq"
      />

      <CtaBand />
    </>
  );
}
