import { ArrowRight, Check, ExternalLink, MoveHorizontal } from 'lucide-react';
import { otherRivals, type CompareRival } from '@/lib/compare';
import { CtaBand } from './CtaBand';
import { FaqSection } from './FaqSection';
import { PageLink } from './PageLink';
import { SitePageIntro } from './SitePageIntro';

export function CompareDetail({ rival }: { rival: CompareRival }) {
  const others = otherRivals(rival);

  return (
    <>
      <SitePageIntro kicker={`Compare · vs ${rival.name}`} title={rival.headline} lede={rival.lede} />

      <section aria-labelledby="at-a-glance" className="border-b border-border">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
                At a glance
              </p>
              <h2
                id="at-a-glance"
                className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
              >
                Side by side.
              </h2>
            </div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Checked {rival.pricesChecked}
            </p>
          </div>

          <p className="mt-6 flex items-center gap-1.5 text-xs text-muted-foreground md:hidden">
            <MoveHorizontal className="size-3.5 shrink-0" aria-hidden />
            Swipe the table sideways to see {rival.name} next to CloudBills.
          </p>

          <div
            className="mt-4 overflow-x-auto rounded-sm border border-border md:mt-8"
            role="region"
            aria-label={`CloudBills and ${rival.name} compared`}
            tabIndex={0}
          >
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <caption className="sr-only">
                CloudBills compared with {rival.name}
              </caption>
              <thead>
                <tr className="bg-muted/50">
                  <th
                    scope="col"
                    className="w-[18%] px-5 py-4 font-mono text-[10px] font-normal uppercase tracking-[0.16em] text-muted-foreground"
                  >
                    Feature
                  </th>
                  <th
                    scope="col"
                    className="w-[41%] border-l border-border bg-highlight/40 px-5 py-4 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-brand-deep"
                  >
                    CloudBills
                  </th>
                  <th
                    scope="col"
                    className="w-[41%] border-l border-border px-5 py-4 font-mono text-[10px] font-normal uppercase tracking-[0.16em] text-muted-foreground"
                  >
                    {rival.name}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rival.rows.map((row) => (
                  <tr key={row.label} className="border-t border-border align-top">
                    <th scope="row" className="px-5 py-4 text-sm font-medium">
                      {row.label}
                    </th>
                    <td className="border-l border-border bg-highlight/20 px-5 py-4 leading-relaxed text-foreground/90">
                      {row.cloudbills}
                    </td>
                    <td className="border-l border-border px-5 py-4 leading-relaxed text-muted-foreground">
                      {row.rival}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Rival details are as published by {rival.vendor} or third-party guides on the date
            shown; CloudBills details are as shipped in the product.
          </p>
        </div>
      </section>

      <section aria-labelledby="honest" className="border-b border-border bg-muted/25">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            The honest part
          </p>
          <h2
            id="honest"
            className="mt-3 max-w-2xl font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            Where each product is the better choice.
          </h2>

          <div className="mt-8 grid gap-4 lg:grid-cols-2">
            <article className="rounded-sm border border-border bg-card p-6">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Pick {rival.name} if
              </p>
              <ul className="mt-4 space-y-3">
                {rival.rivalBestFor.map((point) => (
                  <li key={point} className="flex gap-3 text-sm leading-relaxed text-muted-foreground">
                    <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </article>

            <article className="relative overflow-hidden rounded-sm border border-primary/40 bg-card p-6">
              <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-primary" />
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
                Pick CloudBills if
              </p>
              <ul className="mt-4 space-y-3">
                {rival.cloudbillsBestFor.map((point) => (
                  <li key={point} className="flex gap-3 text-sm leading-relaxed text-foreground/90">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </article>
          </div>
        </div>
      </section>

      <section aria-labelledby="cost" className="border-b border-border">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">Cost</p>
          <h2
            id="cost"
            className="mt-3 max-w-2xl font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            What each costs, and over three years.
          </h2>

          <div className="mt-8 grid gap-4 lg:grid-cols-2">
            <article className="rounded-sm border border-border bg-card p-6">
              <h3 className="font-serif text-xl">CloudBills</h3>
              <dl className="mt-4 divide-y divide-border border-y border-border">
                {rival.cloudbillsPrices.map((line) => (
                  <div key={line.plan} className="grid grid-cols-[1fr_auto] gap-4 py-3">
                    <dt className="text-sm font-medium">{line.plan}</dt>
                    <dd className="text-right text-sm">
                      <span className="font-serif text-base">{line.price}</span>
                      <span className="block text-xs text-muted-foreground">{line.note}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">
                Prices in INR; GST extra where applicable.
              </p>
            </article>

            <article className="rounded-sm border border-border bg-card p-6">
              <h3 className="font-serif text-xl">{rival.name}</h3>
              <dl className="mt-4 divide-y divide-border border-y border-border">
                {rival.rivalPrices.map((line) => (
                  <div key={line.plan} className="grid grid-cols-[1fr_auto] gap-4 py-3">
                    <dt className="text-sm font-medium">{line.plan}</dt>
                    <dd className="text-right text-sm">
                      <span className="font-serif text-base">{line.price}</span>
                      <span className="block text-xs text-muted-foreground">{line.note}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">
                As published by {rival.vendor} or third-party guides; confirm on{' '}
                <a
                  href={rival.pricingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  the vendor&apos;s pricing page
                </a>
                .
              </p>
            </article>
          </div>

          <div className="mt-8 rounded-sm border border-border">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border bg-muted/40 px-5 py-3">
              <h3 className="font-serif text-lg">The three-year cost</h3>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Checked {rival.pricesChecked}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th scope="col" className="px-5 py-3 font-mono text-[10px] font-normal uppercase tracking-[0.16em] text-muted-foreground">
                      Comparison
                    </th>
                    <th scope="col" className="px-5 py-3 font-mono text-[10px] font-normal uppercase tracking-[0.16em] text-muted-foreground">
                      {rival.name}
                    </th>
                    <th scope="col" className="px-5 py-3 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-brand-deep">
                      CloudBills
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rival.threeYear.map((line) => (
                    <tr key={line.label} className="border-b border-border last:border-b-0 align-top">
                      <th scope="row" className="px-5 py-4 text-sm font-medium">
                        {line.label}
                      </th>
                      <td className="px-5 py-4 text-muted-foreground">{line.rival}</td>
                      <td className="bg-highlight/20 px-5 py-4 font-medium text-brand-deep">
                        {line.cloudbills}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-3 max-w-4xl text-xs leading-relaxed text-muted-foreground">
            {rival.threeYearNote}
          </p>
          <p className="mt-4 max-w-4xl rounded-sm border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-foreground/70">
              Price source · checked {rival.pricesChecked} ·{' '}
            </span>
            {rival.priceBasis}
          </p>
        </div>
      </section>

      <section aria-labelledby="migration" className="border-b border-border bg-muted/25">
        <div className="mx-auto max-w-[1180px] px-5 py-12 lg:py-16">
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
                Switching
              </p>
              <h2
                id="migration"
                className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
              >
                Moving from {rival.name} to CloudBills.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Nothing moves by itself, so here is the honest route — and the checks to make
                before you stop using {rival.name}.
              </p>
            </div>
            <ol className="space-y-4">
              {rival.migration.map((step, index) => (
                <li key={step} className="flex gap-4 rounded-sm border border-border bg-card p-4">
                  <span className="font-mono text-[11px] tracking-[0.16em] text-primary">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <p className="text-sm leading-relaxed text-foreground/90">{step}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <FaqSection
        items={rival.faqs}
        kicker="FAQ"
        heading={`${rival.name} questions, answered.`}
        lede={`The questions people actually ask before choosing between CloudBills and ${rival.name}.`}
        id="compare-rival-faq"
      />

      <section aria-labelledby="sources" className="border-t border-border">
        <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-12 lg:grid-cols-2 lg:py-16">
          <div>
            <h2 id="sources" className="font-serif text-2xl leading-tight">
              Sources &amp; dates
            </h2>
            <ul className="mt-4 space-y-2 text-sm">
              {rival.sources.map((source) => (
                <li key={source.label}>
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-start gap-1.5 text-primary hover:underline"
                  >
                    <span>{source.label}</span>
                    <ExternalLink className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
            <p className="mt-4 max-w-[52ch] text-xs leading-relaxed text-muted-foreground">
              Prices checked {rival.pricesChecked}. Vendors change prices and plans; confirm on the
              vendor&apos;s own website before deciding.
            </p>
          </div>

          <div>
            <h2 className="font-serif text-2xl leading-tight">Other comparisons</h2>
            <ul className="mt-4 grid gap-2 sm:grid-cols-2">
              {others.map((other) => (
                <li key={other.slug}>
                  <PageLink
                    href={`/compare/${other.slug}`}
                    className="group flex items-center justify-between gap-3 rounded-sm border border-border bg-card px-4 py-3 text-sm transition-colors hover:border-primary/60"
                  >
                    <span>CloudBills vs {other.name}</span>
                    <ArrowRight className="size-3.5 text-primary transition-transform group-hover:translate-x-0.5" />
                  </PageLink>
                </li>
              ))}
            </ul>
            <PageLink
              href="/compare"
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
            >
              All comparisons
              <ArrowRight className="size-3.5" />
            </PageLink>
          </div>
        </div>
      </section>

      <CtaBand
        title={`Try CloudBills before you decide.`}
        copy={`7-day free trial, no card required. The trial workspace opens with sample books — post a voucher and compare it with ${rival.name} on your own books.`}
      />
    </>
  );
}
