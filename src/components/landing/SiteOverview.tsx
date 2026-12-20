import { ArrowRight } from 'lucide-react';
import { PageLink } from './PageLink';

const PAGES = [
  {
    path: '/product',
    kicker: '01 · Product',
    title: 'Every screen, one ledger',
    copy: 'Masters, day book, GST vouchers, return working papers and the BUSY/Tally migration \u2014 what each screen does and who it is for.',
  },
  {
    path: '/compare',
    kicker: '02 · Compare',
    title: 'How it stacks up',
    copy: 'Honest side-by-sides with TallyPrime, BUSY, Zoho Books, Vyapar and myBillBook \u2014 features, real costs and where each rival is the better choice.',
  },
  {
    path: '/demo',
    kicker: '03 · Demo',
    title: 'Watch it post',
    copy: 'A guided walkthrough of the working screens: voucher entry, the day book and a GST filing, end to end.',
  },
  {
    path: '/pricing',
    kicker: '04 · Pricing',
    title: 'Plans in INR',
    copy: 'Monthly or yearly billing, 7-day free trial on every plan, no card required. Switch cycles without a sales call.',
  },
  {
    path: '/portals',
    kicker: '05 · Portals',
    title: 'One sign-in, two consoles',
    copy: 'The client workspace for the business, the firm console for the CA. One sign-in form routes you by your email.',
  },
  {
    path: '/about',
    kicker: '06 · About',
    title: 'Who builds CloudBills',
    copy: 'The company behind the ledger, what CloudBills does and deliberately does not claim, and how support works.',
  },
];

export function SiteOverview() {
  return (
    <section aria-labelledby="site-overview" className="border-b border-border bg-muted/25">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        <div className="max-w-2xl">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            Where to go next
          </p>
          <h2
            id="site-overview"
            className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            The site, page by page.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
            Six pages cover what CloudBills does, how it compares, what it costs and who
            builds it. Start anywhere.
          </p>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PAGES.map((page) => (
            <PageLink
              key={page.path}
              href={page.path}
              className="group flex flex-col rounded-sm border border-border bg-card p-5 transition-colors hover:border-primary/60"
            >
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
                {page.kicker}
              </p>
              <h3 className="mt-3 font-serif text-xl leading-tight">{page.title}</h3>
              <p className="mt-2 max-w-[44ch] flex-1 text-sm leading-relaxed text-muted-foreground">
                {page.copy}
              </p>
              <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
                Open
                <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </PageLink>
          ))}
        </div>
      </div>
    </section>
  );
}
