import { ArrowRight } from 'lucide-react';
import { BrandLockup } from '@/components/brand/Logo';
import { buttonClasses } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { SitePage } from '@/lib/route';
import { PageLink } from './PageLink';

const SECTIONS: { page: SitePage; path: string; label: string }[] = [
  { page: 'product', path: '/product', label: 'Product' },
  { page: 'compare', path: '/compare', label: 'Compare' },
  { page: 'demo', path: '/demo', label: 'Demo' },
  { page: 'pricing', path: '/pricing', label: 'Pricing' },
  { page: 'about', path: '/about', label: 'About' },
];

function isActive(page: SitePage, section: SitePage): boolean {
  if (page === section) return true;
  return section === 'compare' && page.startsWith('compare-');
}

export function LandingHeader({ page }: { page: SitePage }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/92 backdrop-blur">
      <div className="mx-auto max-w-[1180px] px-4 sm:px-5">
        <div className="flex h-16 items-center justify-between gap-2 sm:gap-4">
          <PageLink href="/" aria-label="CloudBills home" className="min-w-0 rounded-sm">
            <BrandLockup size={40} wordmarkClassName="text-xl max-[359px]:hidden sm:text-2xl" />
          </PageLink>

          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            {SECTIONS.map((section) => (
              <PageLink
                key={section.path}
                href={section.path}
                aria-current={isActive(page, section.page) ? 'page' : undefined}
                className={cn(
                  'font-mono text-[10px] uppercase tracking-[0.18em] transition-colors hover:text-foreground',
                  isActive(page, section.page) ? 'text-foreground' : 'text-muted-foreground',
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
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-1.5 py-1 text-xs font-medium text-foreground transition-colors hover:text-primary md:hidden lg:inline-flex"
            >
              Sign in
              <ArrowRight className="hidden size-3 lg:block" />
            </a>
            <a
              href="/#/erp/signup"
              className={buttonClasses({
                size: 'sm',
                className: 'shrink-0 whitespace-nowrap px-2.5 sm:px-3',
              })}
            >
              Start free trial
            </a>
          </div>
        </div>

        {/* Phones and the 640–767 gap: the section nav is a slim strip under the bar. */}
        <nav
          aria-label="Site pages"
          className="flex items-center justify-between gap-4 overflow-x-auto border-t border-border/70 py-1.5 md:hidden"
        >
          {SECTIONS.map((section) => (
            <PageLink
              key={section.path}
              href={section.path}
              aria-current={isActive(page, section.page) ? 'page' : undefined}
              className={cn(
                'shrink-0 whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.14em] transition-colors',
                isActive(page, section.page) ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {section.label}
            </PageLink>
          ))}
        </nav>

        {/* The tablet range where the section nav leaves no room for sign-in inline. */}
        <div className="hidden items-center border-t border-border/70 py-2 md:flex lg:hidden">
          <a
            href="/#/erp/login"
            className="inline-flex items-center gap-1.5 rounded-sm py-1 text-xs font-medium text-foreground"
          >
            Sign in to your workspace
            <ArrowRight className="size-3" />
          </a>
        </div>
      </div>
    </header>
  );
}
