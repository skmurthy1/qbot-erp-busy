import { ArrowRight, Building2, Store } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';

export function GatewaySection({ showHeading = true }: { showHeading?: boolean }) {
  return (
    <section id="portals" className="border-y border-border bg-muted/30">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        {showHeading ? (
          <div className="max-w-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              One sign-in
            </p>
            <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
              One sign-in. Two consoles.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Businesses and chartered accountants sign in through the same form. The
              email on your account decides which console opens.
            </p>
          </div>
        ) : null}

        <div className={showHeading ? 'mt-10 grid gap-4 md:grid-cols-2' : 'grid gap-4 md:grid-cols-2'}>
          <article className="relative flex flex-col overflow-hidden rounded-sm border border-border bg-card">
            <span aria-hidden className="h-1 w-full bg-primary" />
            <div className="flex flex-1 flex-col p-6">
              <div className="flex items-center gap-2 text-primary">
                <Store className="size-4" strokeWidth={1.8} aria-hidden />
                <p className="font-mono text-[10px] uppercase tracking-[0.18em]">
                  For businesses
                </p>
              </div>
              <h3 className="mt-4 font-serif text-2xl leading-tight">Client ERP portal</h3>
              <p className="mt-2 max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
                Create one account per firm, post the day&apos;s vouchers and keep the
                trial balance honest. The books live in the cloud, so the same company
                opens on whichever device you reach for.
              </p>
              <p className="mt-4 rounded-sm border border-border bg-muted/60 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                cloud workspace · saved as you work
              </p>
              <div className="mt-6 flex-1" />
              <a
                href="/#/erp/login"
                className={buttonClasses({ className: 'group w-full sm:w-auto' })}
              >
                Sign in to your workspace
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </article>

          <article className="relative flex flex-col overflow-hidden rounded-sm border border-border bg-card">
            <span aria-hidden className="h-1 w-full bg-brand-red" />
            <div className="flex flex-1 flex-col p-6">
              <div className="flex items-center gap-2 text-brand-red">
                <Building2 className="size-4" strokeWidth={1.8} aria-hidden />
                <p className="font-mono text-[10px] uppercase tracking-[0.18em]">
                  For chartered accountants
                </p>
              </div>
              <h3 className="mt-4 font-serif text-2xl leading-tight">CA firm portal</h3>
              <p className="mt-2 max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
                Sign in with the email on your firm record and work across every client ledger:
                firm-level dashboard, bulk voucher entry and client subscription controls in one
                place.
              </p>
              <p className="mt-4 rounded-sm border border-border bg-muted/60 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                firm console · one login, every client
              </p>
              <div className="mt-6 flex-1" />
              <a
                href="/#/erp/login"
                className={buttonClasses({ className: 'group w-full sm:w-auto' })}
              >
                Sign in to the firm console
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </article>
        </div>

        <p className="mt-6 max-w-3xl rounded-sm border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          One sign-in form for both. The email on your account decides whether you land
          in the business workspace or the CA firm console &mdash; there is no separate
          button to pick.
        </p>
      </div>
    </section>
  );
}
