import { ArrowRight, ArrowUpRight, Store, ShieldCheck } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';

export function GatewaySection({ onAdminClick }: { onAdminClick: () => void }) {
  return (
    <section id="portals" className="border-y border-border bg-muted/30">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        <div className="max-w-2xl">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            Choose your door
          </p>
          <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
            Two doors. One ledger.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
            The same books, viewed from the shop floor or from the admin desk.
          </p>
        </div>

        <div className="mt-10 grid gap-4 md:grid-cols-2">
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
                href="#/erp"
                className={buttonClasses({ className: 'group w-full sm:w-auto' })}
              >
                Open client portal
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </article>

          <article className="relative flex flex-col overflow-hidden rounded-sm border border-border bg-card">
            <span aria-hidden className="h-1 w-full bg-brand-red" />
            <div className="flex flex-1 flex-col p-6">
              <div className="flex items-center gap-2 text-brand-red">
                <ShieldCheck className="size-4" strokeWidth={1.8} aria-hidden />
                <p className="font-mono text-[10px] uppercase tracking-[0.18em]">
                  For Nexora staff
                </p>
              </div>
              <h3 className="mt-4 font-serif text-2xl leading-tight">Super admin</h3>
              <p className="mt-2 max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
                Manage tenant databases, subscription health, pricing and WhatsApp
                payment reminders from one desk.
              </p>
              <p className="mt-4 rounded-sm border border-border bg-muted/60 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                staff console · opens in its own window
              </p>
              <div className="mt-6 flex-1" />
              <button
                type="button"
                onClick={onAdminClick}
                className={buttonClasses({ variant: 'secondary', className: 'group w-full sm:w-auto' })}
              >
                Open admin console
                <ArrowUpRight className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
              </button>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
