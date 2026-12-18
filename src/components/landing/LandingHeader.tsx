import { ArrowRight } from 'lucide-react';
import { BrandLockup } from '@/components/brand/Logo';
import { buttonClasses } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { SitePage } from '@/lib/route';
import { PageLink } from './PageLink';

const SECTIONS: { page: Exclude<SitePage, 'home'>; path: string; label: string }[] = [
  { page: 'product', path: '/product', label: 'Product' },
  { page: 'demo', path: '/demo', label: 'Demo' },
  { page: 'pricing', path: '/pricing', label: 'Pricing' },
  { page: 'portals', path: '/portals', label: 'Portals' },
];

export function LandingHeader({ page }: { page: SitePage }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/92 backdrop-blur">
      <div className="mx-auto max-w-[1180px] px-5">
        <div className="flex h-16 items-center justify-between gap-4">
          <PageLink href="/" aria-label="CloudBills home" className="rounded-sm">
            <BrandLockup size={40} wordmarkClassName="text-2xl" />
          </PageLink>

          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            {SECTIONS.map((section) => (
              <PageLink
                key={section.path}
                href={section.path}
                aria-current={page === section.page ? 'page' : undefined}
                className={cn(
                  'font-mono text-[10px] uppercase tracking-[0.18em] transition-colors hover:text-foreground',
                  page === section.page ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {section.label}
              </PageLink>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            {/* Hidden only at md–lg, where the section nav returns and the row would crowd. */}
            <a
              href="/#/erp/login"
              className="hidden items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-medium text-foreground transition-colors hover:text-primary sm:inline-flex md:hidden lg:inline-flex"
            >
              Client Login
              <ArrowRight className="size-3" />
            </a>
            <a
              href="/#/firm/login"
              className="hidden rounded-sm px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground sm:inline-flex md:hidden lg:inline-flex"
            >
              CA Login
            </a>
            <a href="/#/erp/signup" className={buttonClasses({ size: 'sm' })}>
              Start free trial
            </a>
          </div>
        </div>

        {/* Phones and the 640–767 gap: the section nav is a slim strip under the bar. */}
        <nav
          aria-label="Site pages"
          className="flex items-center justify-between gap-3 overflow-x-auto border-t border-border/70 py-1.5 md:hidden"
        >
          {SECTIONS.map((section) => (
            <PageLink
              key={section.path}
              href={section.path}
              aria-current={page === section.page ? 'page' : undefined}
              className={cn(
                'shrink-0 whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.14em] transition-colors',
                page === section.page ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {section.label}
            </PageLink>
          ))}
        </nav>

        {/* Phones, and the tablet range where the section nav leaves no room inline. */}
        <div className="flex items-center gap-5 border-t border-border/70 py-2 sm:hidden md:flex lg:hidden">
          <a
            href="/#/erp/login"
            className="inline-flex items-center gap-1.5 rounded-sm py-1 text-xs font-medium text-foreground"
          >
            Client Login
            <ArrowRight className="size-3" />
          </a>
          <a
            href="/#/firm/login"
            className="rounded-sm py-1 text-xs font-medium text-muted-foreground"
          >
            CA Login
          </a>
        </div>
      </div>
    </header>
  );
}
