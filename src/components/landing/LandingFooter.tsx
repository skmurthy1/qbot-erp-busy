import { BrandLockup } from '@/components/brand/Logo';

const PRODUCT_LINKS = [
  { id: 'demo', label: 'Product tour' },
  { id: 'product', label: 'Day book' },
  { id: 'product', label: 'GST vouchers' },
  { id: 'product', label: 'BUSY .DAT migration' },
  { id: 'product', label: 'WhatsApp reminders' },
];

export function LandingFooter({ onAdminClick }: { onAdminClick: () => void }) {
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto max-w-[1180px] px-5 py-12">
        <div className="grid gap-8 md:grid-cols-[1.3fr_1fr_1fr_1fr]">
          <div>
            <BrandLockup size={24} wordmarkClassName="text-lg" />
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
                  <button
                    type="button"
                    onClick={() =>
                      document
                        .getElementById(link.id)
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    }
                    className="text-foreground/80 transition-colors hover:text-primary"
                  >
                    {link.label}
                  </button>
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
                <a href="#/erp" className="text-foreground/80 transition-colors hover:text-primary">
                  Client portal
                </a>
              </li>
              <li>
                <a
                  href="#/erp/signup"
                  className="text-foreground/80 transition-colors hover:text-primary"
                >
                  Start a trial
                </a>
              </li>
              <li>
                <button
                  type="button"
                  onClick={onAdminClick}
                  title="Open the Super Admin console in a separate window"
                  className="text-foreground/80 transition-colors hover:text-primary"
                >
                  Super admin
                </button>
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
          <span>© 2026 Nexora Books</span>
          <span>Made for Indian businesses</span>
        </div>
      </div>
    </footer>
  );
}
