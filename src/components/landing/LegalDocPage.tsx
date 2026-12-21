import { Fragment } from 'react';
import { LEGAL_CONTACT, type LegalDoc } from '@/lib/legal';
import { PageLink } from './PageLink';
import { SitePageIntro } from './SitePageIntro';

const LINK =
  'text-foreground underline decoration-border underline-offset-2 transition-colors hover:text-primary';
const SECTION_LABEL = 'font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground';

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CONTACT_TOKEN = new RegExp(
  `(${escapeRe(LEGAL_CONTACT.email)}|${escapeRe(LEGAL_CONTACT.phone)})`,
  'g',
);

/** Turns the published email and phone inside a clause into real links. */
function Clause({ text }: { text: string }) {
  return (
    <>
      {text.split(CONTACT_TOKEN).map((part, index) => {
        if (part === LEGAL_CONTACT.email) {
          return (
            <a key={index} className={LINK} href={`mailto:${LEGAL_CONTACT.email}`}>
              {part}
            </a>
          );
        }
        if (part === LEGAL_CONTACT.phone) {
          return (
            <a key={index} className={LINK} href={LEGAL_CONTACT.phoneHref}>
              {part}
            </a>
          );
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

const SIBLINGS = [
  { href: '/terms', label: 'Terms of service' },
  { href: '/refund', label: 'Cancellation & refund policy' },
  { href: '/privacy', label: 'Privacy policy' },
];

export function LegalDocPage({
  doc,
  self,
}: {
  doc: LegalDoc;
  self: '/terms' | '/refund';
}) {
  return (
    <>
      <SitePageIntro kicker={doc.kicker} title={doc.title} lede={doc.lede} />

      <section className="border-b border-border">
        <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-12 lg:grid-cols-[220px_minmax(0,1fr)] lg:py-16">
          <aside className="hidden lg:sticky lg:top-24 lg:block lg:self-start">
            <p className={SECTION_LABEL}>On this page</p>
            <ul className="mt-3 space-y-2 border-l border-border pl-3 text-xs">
              {doc.sections.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    className="block text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
          </aside>

          <div className="min-w-0 max-w-3xl">
            <p className={SECTION_LABEL}>Last updated · {LEGAL_CONTACT.updated}</p>

            <div className="mt-8 space-y-10">
              {doc.sections.map((section) => (
                <section
                  key={section.id}
                  id={section.id}
                  aria-labelledby={`${section.id}-title`}
                  className="scroll-mt-24"
                >
                  <h2
                    id={`${section.id}-title`}
                    className="font-serif text-xl leading-snug tracking-[-0.01em] sm:text-2xl"
                  >
                    {section.label}
                  </h2>
                  <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-foreground">
                    {section.paras.map((para, index) => (
                      <p key={index}>
                        <Clause text={para} />
                      </p>
                    ))}
                    {section.bullets ? (
                      <ul className="list-disc space-y-1.5 pl-5">
                        {section.bullets.map((bullet, index) => (
                          <li key={index}>
                            <Clause text={bullet} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </section>
              ))}

              <div className="rounded-sm border border-border bg-card p-4">
                <p className={SECTION_LABEL}>The other documents in this set</p>
                <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  {SIBLINGS.filter((entry) => entry.href !== self).map((entry) => (
                    <li key={entry.href}>
                      <PageLink href={entry.href} className={LINK}>
                        {entry.label}
                      </PageLink>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
