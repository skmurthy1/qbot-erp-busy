import { BrandLockup } from '@/components/brand/Logo';
import { PageLink } from './PageLink';

const PRODUCT_LINKS = [
  { path: '/product', label: 'Product tour' },
  { path: '/demo', label: 'Demo video' },
  { path: '/product#masters', label: 'Day book' },
  { path: '/product#gst', label: 'GST vouchers' },
  { path: '/product#busy', label: 'BUSY .DAT migration' },
  { path: '/product#whatsapp', label: 'WhatsApp reminders' },
];

const COMPARE_LINKS = [
  { path: '/compare/tally', label: 'vs TallyPrime' },
  { path: '/compare/busy', label: 'vs BUSY' },
  { path: '/compare/zoho-books', label: 'vs Zoho Books' },
  { path: '/compare/vyapar', label: 'vs Vyapar' },
  { path: '/compare/mybillbook', label: 'vs myBillBook' },
  { path: '/compare', label: 'All comparisons' },
];

const COMPANY_LINKS = [
  { path: '/#/erp/login', label: 'Sign in' },
  { path: '/#/erp/signup', label: 'Start a free trial' },
  { path: '/portals', label: 'Client & CA portals' },
  { path: '/pricing', label: 'Pricing' },
  { path: '/about', label: 'About' },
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
            <p className="mt-3 max-w-[34ch] text-xs leading-relaxed text-muted-foreground">
              Browser-based GST billing, day book and return working papers for
              GST-registered businesses in India and the CA firms that keep their books.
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
              Compare
            </p>
            <ul className="mt-3 space-y-2 text-xs">
              {COMPARE_LINKS.map((link) => (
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
              Company
            </p>
            <ul className="mt-3 space-y-2 text-xs">
              {COMPANY_LINKS.map((link) => (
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
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          <span>© 2026 CloudBills · Built by Nexora Softwares</span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <PageLink href="/privacy" className="transition-colors hover:text-foreground">
              Privacy policy
            </PageLink>
            <span>Built in India for GST-registered businesses</span>
          </span>
        </div>
      </div>
    </footer>
  );
}
