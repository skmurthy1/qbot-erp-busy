import { ArrowRight, Building2, Store } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';

export function GatewaySection({ showHeading = true }: { showHeading?: boolean }) {
  return (
    <section id="portals" className="border-y border-border bg-muted/30">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        {showHeading ? (
          <div className="max-w-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Choose your door
            </p>
            <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
              Two doors. One ledger.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              The same books, viewed from the shop floor or from the CA firm&apos;s desk.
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
                Login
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
                Sign in with the email on your practice account and the console opens instead of
                the books: firm-level dashboard, bulk voucher entry and client subscription
                controls in one place.
              </p>
              <p className="mt-4 rounded-sm border border-border bg-muted/60 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                firm console · one login, every client
              </p>
              <div className="mt-6 flex-1" />
              <a
                href="/#/firm"
                className="mt-2 inline-flex items-center gap-1 self-start text-xs text-muted-foreground transition-colors hover:text-brand-red"
              >
                Sign in with a firm ID instead
                <ArrowRight className="size-3" />
              </a>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
