import { Plus } from 'lucide-react';
import type { FaqItem } from '@/lib/faq';

export function FaqSection({
  items,
  kicker = 'FAQ',
  heading = 'Questions, answered.',
  lede,
  id = 'faq',
}: {
  items: FaqItem[];
  kicker?: string;
  heading?: string;
  lede?: string;
  id?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="border-t border-border">
      <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-16 lg:grid-cols-[0.78fr_1.22fr] lg:py-20">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">{kicker}</p>
          <h2
            id={`${id}-heading`}
            className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            {heading}
          </h2>
          {lede ? (
            <p className="mt-3 max-w-[40ch] text-sm leading-relaxed text-muted-foreground sm:text-base">
              {lede}
            </p>
          ) : null}
        </div>

        <div className="border-t border-border">
          {items.map((item) => (
            <details key={item.q} className="group border-b border-border">
              <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-5 [&::-webkit-details-marker]:hidden">
                <span className="font-serif text-base leading-snug sm:text-lg">{item.q}</span>
                <Plus
                  aria-hidden
                  className="mt-1 size-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-45"
                />
              </summary>
              <p className="max-w-[64ch] pb-5 text-sm leading-relaxed text-muted-foreground">
                {item.a}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
