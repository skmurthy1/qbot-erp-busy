import { BrandLockup } from '@/components/brand/Logo';
import { PageLink } from './PageLink';

const PRODUCT_LINKS = [
  { path: '/demo', label: 'Product tour' },
  { path: '/product#masters', label: 'Day book' },
  { path: '/product#gst', label: 'GST vouchers' },
  { path: '/product#busy', label: 'BUSY .DAT migration' },
  { path: '/product#whatsapp', label: 'WhatsApp reminders' },
];

export function LandingFooter() {
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto max-w-[1180px] px-5 py-12">
        <div className="grid gap-8 md:grid-cols-[1.3fr_1fr_1fr_1fr]">
          <div>
            <PageLink href="/" aria-label="CloudBills home" className="inline-block rounded-sm">
              <BrandLockup size={34} wordmarkClassName="text-xl" />
            </PageLink>
            <p className="mt-3 max-w-[32ch] text-xs leading-relaxed text-muted-foreground">
              GST-ready books for Indian businesses and the CA firms that keep them
              honest.
            </p>
          </div>

          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Product
            </p>
            <ul className="mt-3 space-y-2 text-xs">
              {PRODUCT_LINKS.map((link) => (
                <li key={link.label}>
                  <PageLink
                    href={link.path}
                    className="text-foreground/80 transition-colors hover:text-primary"
                  >
                    {link.label}
                  </PageLink>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Portals
            </p>
            <ul className="mt-3 space-y-2 text-xs">
              <li>
                <a href="/#/erp/login" className="text-foreground/80 transition-colors hover:text-primary">
                  Client Login
                </a>
              </li>
              <li>
                <a href="/#/erp/login" className="text-foreground/80 transition-colors hover:text-primary">
                  CA Login
                </a>
              </li>
              <li>
                <a
                  href="/#/erp/signup"
                  className="text-foreground/80 transition-colors hover:text-primary"
                >
                  Start a trial
                </a>
              </li>
            </ul>
          </div>

          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Getting in
            </p>
            <ul className="mt-3 space-y-2 font-mono text-[11px] text-foreground/80">
              <li>Create an account — one cloud workspace each</li>
              <li>Sign in on any device, books stay in step</li>
              <li>Bring history: Tally XML, CSV, BUSY export</li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          <span>© 2026 CloudBills</span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <PageLink href="/privacy" className="transition-colors hover:text-foreground">
              Privacy policy
            </PageLink>
            <span>Made for Indian businesses</span>
          </span>
        </div>
      </div>
    </footer>
  );
}
