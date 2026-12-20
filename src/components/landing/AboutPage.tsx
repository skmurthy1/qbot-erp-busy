import { ArrowRight, Check, Mail, MessageSquareText, Phone } from 'lucide-react';
import { CtaBand } from './CtaBand';
import { PageLink } from './PageLink';
import { SitePageIntro } from './SitePageIntro';

const FACTS = [
  { label: 'Who it is for', value: 'GST-registered businesses in India and the chartered accountants (CAs) who keep their books' },
  { label: 'Where it runs', value: 'Any modern browser on a computer, tablet or phone \u2014 nothing to install' },
  { label: 'What it costs', value: '\u20b9500/month or \u20b94,000/year Individual; \u20b92,000/month or \u20b920,000/year CA Firm; GST extra where applicable' },
  { label: 'To try it', value: '7-day free trial on every plan, no card required' },
];

const HONESTY = [
  'CloudBills does not connect to the GST portal or the IRP. It prepares GSTR-1 as JSON for the portal\u2019s offline utility, imports GSTR-2B for reconciliation, computes GSTR-3B and records e-invoice and e-Way numbers in registers. You upload and submit on the portal.',
  'It is not an offline desktop app. CloudBills runs in the browser with a cloud workspace, so it needs an internet connection while you work.',
  'Our comparison pages say plainly where a competitor is the better choice \u2014 for example direct portal upload or offline desktop working.',
  'You will not find invented testimonials, customer counts, ratings or awards on this site.',
];

export function AboutPage() {
  return (
    <>
      <SitePageIntro
        kicker="About"
        title="The ledger behind CloudBills."
        lede="CloudBills is browser-based GST billing and accounting software, built and supported by Nexora Softwares in India."
      />

      <section aria-labelledby="about-product" className="border-b border-border">
        <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-12 lg:grid-cols-[1.1fr_0.9fr] lg:py-16">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              The product
            </p>
            <h2
              id="about-product"
              className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
            >
              Accounting for how GST actually works.
            </h2>
            <div className="mt-5 space-y-4 text-sm leading-relaxed text-muted-foreground sm:text-base">
              <p>
                GST (Goods and Services Tax) is the tax India levies on the sale of goods and
                services. A sale inside your state splits into CGST + SGST; a sale across states
                carries IGST; every line needs an HSN code and a rate. CloudBills works that split
                out on each invoice and carries it through the books.
              </p>
              <p>
                Underneath sits a Tally-style day book: ten voucher types on function keys your
                staff may already know, ledgers and stock masters, inventory and orders, a trial
                balance, profit &amp; loss, balance sheet and ratios. On top sit the working papers
                for the month: GSTR-1 JSON for the GST portal&rsquo;s offline utility, GSTR-2B
                reconciliation, GSTR-3B working and an ITC workbench.
              </p>
              <p>
                For a chartered accountant, the CA firm console works across client firms with bulk
                voucher entry and client subscription controls. For an owner-run business, WhatsApp
                payment reminders chase dues with UPI links, and BUSY .DAT or Tally XML/CSV
                imports bring the history across.
              </p>
            </div>
          </div>

          <aside className="h-fit rounded-sm border border-border bg-card p-6">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
              CloudBills at a glance
            </p>
            <dl className="mt-4 divide-y divide-border border-y border-border">
              {FACTS.map((fact) => (
                <div key={fact.label} className="py-4">
                  <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    {fact.label}
                  </dt>
                  <dd className="mt-1 text-sm leading-relaxed text-foreground/90">{fact.value}</dd>
                </div>
              ))}
            </dl>
          </aside>
        </div>
      </section>

      <section aria-labelledby="about-honesty" className="border-b border-border bg-muted/25">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
                Straight talk
              </p>
              <h2
                id="about-honesty"
                className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
              >
                What CloudBills does not claim.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
                A ledger is only worth something if the numbers are true. The same goes for the
                words on this website.
              </p>
            </div>
            <ul className="space-y-3">
              {HONESTY.map((line) => (
                <li
                  key={line}
                  className="flex gap-3 rounded-sm border border-border bg-card px-4 py-3 text-sm leading-relaxed text-foreground/90"
                >
                  <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section aria-labelledby="about-support" className="border-b border-border">
        <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-12 lg:grid-cols-[1fr_1fr] lg:py-16">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Who builds and supports it
            </p>
            <h2
              id="about-support"
              className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
            >
              Built by Nexora Softwares.
            </h2>
            <p className="mt-4 max-w-[52ch] text-sm leading-relaxed text-muted-foreground sm:text-base">
              CloudBills is built and supported by Nexora Softwares, a software company in India.
              Questions, bugs and feature requests go to a real support inbox, and you can raise
              them from inside the workspace.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <PageLink href="/product" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                Product tour
                <ArrowRight className="size-3.5" />
              </PageLink>
              <PageLink href="/compare" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                How CloudBills compares
                <ArrowRight className="size-3.5" />
              </PageLink>
              <PageLink href="/privacy" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                Privacy policy
                <ArrowRight className="size-3.5" />
              </PageLink>
            </div>
          </div>

          <div className="grid gap-3">
            <div className="flex items-start gap-4 rounded-sm border border-border bg-card p-5">
              <MessageSquareText className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.6} aria-hidden />
              <div>
                <h3 className="font-serif text-lg leading-snug">In-app support tickets</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  Raise a ticket from inside your workspace, with up to two screenshots attached,
                  and follow the replies there.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 rounded-sm border border-border bg-card p-5">
              <Mail className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.6} aria-hidden />
              <div>
                <h3 className="font-serif text-lg leading-snug">Email</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  <a href="mailto:nexorasoftwares@gmail.com" className="text-primary hover:underline">
                    nexorasoftwares@gmail.com
                  </a>{' '}
                  &mdash; the same contact published in our privacy policy.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 rounded-sm border border-border bg-card p-5">
              <Phone className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.6} aria-hidden />
              <div>
                <h3 className="font-serif text-lg leading-snug">Phone</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  <a href="tel:+918197590985" className="text-primary hover:underline">
                    +91 81975 90985
                  </a>
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <CtaBand />
    </>
  );
}
