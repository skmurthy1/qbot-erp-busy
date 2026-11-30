import { ArrowRight } from 'lucide-react';
import { BrandLockup } from '@/components/brand/Logo';
import { buttonClasses } from '@/components/ui/Button';

const SECTIONS = [
  { id: 'product', label: 'Product' },
  { id: 'demo', label: 'Demo' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'portals', label: 'Portals' },
];

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function LandingHeader({ onAdminClick }: { onAdminClick: () => void }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/92 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-[1180px] items-center justify-between gap-4 px-5">
        <a href="#/" aria-label="Nexora Books home" className="rounded-sm">
          <BrandLockup size={28} wordmarkClassName="text-xl" />
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
          {SECTIONS.map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => scrollTo(section.id)}
              className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground transition-colors hover:text-foreground"
            >
              {section.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <a
            href="#/erp"
            className="hidden items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-medium text-foreground transition-colors hover:text-primary lg:inline-flex"
          >
            Client portal
            <ArrowRight className="size-3" />
          </a>
          <button
            type="button"
            onClick={onAdminClick}
            title="Open the Super Admin console in a separate window"
            className="hidden rounded-sm px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
          >
            Super admin
          </button>
          <a href="#/erp/signup" className={buttonClasses({ size: 'sm' })}>
            Start free trial
          </a>
        </div>
      </div>
    </header>
  );
}
