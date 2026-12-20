import { ArrowRight } from 'lucide-react';
import { PageLink } from './PageLink';

export function CtaBand({
  title = 'Start with your own books, free for 7 days.',
  copy = 'No card required. The workspace opens with sample books you can replace, and you can take a JSON backup at any time.',
}: {
  title?: string;
  copy?: string;
}) {
  return (
    <section aria-labelledby="cta-band" className="border-t border-border bg-brand-deep text-white">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8 px-5 py-14 lg:flex-row lg:items-center lg:justify-between lg:py-16">
        <div className="max-w-2xl">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-highlight">
            Get started
          </p>
          <h2
            id="cta-band"
            className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            {title}
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-white/80 sm:text-base">{copy}</p>
          <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-white/60">
            Prices in INR · GST extra where applicable
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <a
            href="/#/erp/signup"
            className="group inline-flex h-11 items-center justify-center gap-2 rounded-sm bg-white px-5 text-sm font-medium text-brand-deep transition-colors hover:bg-highlight"
          >
            Start the free trial
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </a>
          <PageLink
            href="/pricing"
            className="inline-flex h-11 items-center justify-center rounded-sm border border-white/40 px-5 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            See pricing
          </PageLink>
        </div>
      </div>
    </section>
  );
}
