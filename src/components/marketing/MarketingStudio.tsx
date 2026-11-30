import { lazy, Suspense, useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  Images,
  LayoutDashboard,
  ListChecks,
  Megaphone,
  PenLine,
  PlayCircle,
  Settings2,
} from 'lucide-react';
import { BrandLockup } from '@/components/brand/Logo';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { navigate, type MarketingTab, type Route } from '@/lib/route';
import { cn } from '@/lib/cn';
import { MarketingProvider, useMarketing } from '@/state/marketing/MarketingProvider';
import { SimulationBadge } from './primitives';
import { MarketingOverview } from './MarketingOverview';
import { MarketingCalendar } from './MarketingCalendar';
import { MarketingComposer } from './MarketingComposer';
import { MarketingQueue } from './MarketingQueue';
import { MarketingAssets } from './MarketingAssets';
import { MarketingSetup } from './MarketingSetup';

const StrategyLibrary = lazy(() => import('./MarketingStrategy'));

const NAV: { id: MarketingTab; label: string; description: string; icon: typeof LayoutDashboard }[] = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Plan health, cadence and what needs attention.',
    icon: LayoutDashboard,
  },
  {
    id: 'calendar',
    label: 'Calendar',
    description: 'The 90-day plan, by day and by week.',
    icon: CalendarDays,
  },
  {
    id: 'composer',
    label: 'Composer',
    description: 'Write once, preview per platform and schedule.',
    icon: PenLine,
  },
  {
    id: 'queue',
    label: 'Queue',
    description: 'Approve, schedule, publish and record results.',
    icon: ListChecks,
  },
  {
    id: 'assets',
    label: 'Assets',
    description: 'Images, videos and generated cards.',
    icon: Images,
  },
  {
    id: 'strategy',
    label: 'Strategy',
    description: 'The nine documents, guardrails and blockers.',
    icon: BookOpen,
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Simulated accounts, rules and data.',
    icon: Settings2,
  },
];

function navLink(
  item: (typeof NAV)[number],
  active: boolean,
  compact: boolean,
  onClick: () => void,
) {
  const Icon = item.icon;
  return (
    <button
      key={item.id}
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-sm border-l-2 py-2 text-left text-xs transition-colors',
        compact ? 'shrink-0 border-b-2 border-l-0 px-3 py-2' : 'w-full border-l-2 px-2.5',
        active
          ? 'border-primary bg-card font-medium text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" />
      {compact ? item.label.split(' ')[0] : item.label}
    </button>
  );
}

function StudioShell({
  route,
  composerSeed,
  composerEditId,
  setComposerSeed,
  setComposerEditId,
}: {
  route: Route;
  composerSeed: string | null;
  composerEditId: string | null;
  setComposerSeed: (value: string | null) => void;
  setComposerEditId: (value: string | null) => void;
}) {
  const { runDueNow, saveStatus } = useMarketing();
  const { toast } = useToast();
  const active = NAV.find((item) => item.id === route.marketingTab) ?? NAV[0];

  const go = (tab: MarketingTab) => {
    if (tab !== 'composer') {
      setComposerSeed(null);
      setComposerEditId(null);
    }
    navigate({ area: 'marketing', marketingTab: tab });
  };

  const compose = (date?: string) => {
    setComposerSeed(date ?? null);
    setComposerEditId(null);
    navigate({ area: 'marketing', marketingTab: 'composer' });
  };

  const edit = (postId: string) => {
    setComposerSeed(null);
    setComposerEditId(postId);
    navigate({ area: 'marketing', marketingTab: 'composer' });
  };

  const handleRun = () => {
    const count = runDueNow();
    toast(
      count > 0
        ? `Started ${count} simulated publish${count === 1 ? '' : 'es'}.`
        : 'Nothing is due right now.',
      count > 0 ? 'success' : 'default',
    );
  };

  const content = useMemo(() => {
    switch (route.marketingTab) {
      case 'calendar':
        return <MarketingCalendar onCompose={compose} onEdit={edit} />;
      case 'composer':
        return (
          <MarketingComposer
            key={`${composerEditId ?? 'new'}-${composerSeed ?? ''}`}
            initialDate={composerSeed}
            editPostId={composerEditId}
            onSaved={() => navigate({ area: 'marketing', marketingTab: 'queue' })}
          />
        );
      case 'queue':
        return <MarketingQueue onEdit={edit} />;
      case 'assets':
        return <MarketingAssets />;
      case 'strategy':
        return (
          <Suspense
            fallback={
              <div className="rounded-sm border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
                Loading the strategy library…
              </div>
            }
          >
            <StrategyLibrary />
          </Suspense>
        );
      case 'setup':
        return <MarketingSetup />;
      default:
        return <MarketingOverview onCompose={compose} onOpenTab={go} />;
    }
  }, [route.marketingTab, composerEditId, composerSeed]);

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] flex-col border-r border-border bg-sidebar lg:flex">
        <div className="border-b border-border px-4 py-4">
          <a href="#/" aria-label="Nexora Books public site" className="inline-block rounded-sm">
            <BrandLockup size={24} wordmarkClassName="text-lg" />
          </a>
          <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.2em] text-muted-foreground">
            Marketing studio · simulation
          </p>
        </div>

        <nav aria-label="Marketing studio sections" className="flex-1 space-y-0.5 px-2 py-3">
          {NAV.map((item) => navLink(item, item.id === route.marketingTab, false, () => go(item.id)))}
        </nav>

        <div className="space-y-2 border-t border-border px-3 py-3">
          <SimulationBadge className="w-full justify-center" />
          <a
            href="#/admin/clients"
            className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Megaphone className="size-3.5" />
            Super admin
          </a>
          <a
            href="#/"
            className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PlayCircle className="size-3.5" />
            View public site
          </a>
          <p className="px-2 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
            Local data · demo build
          </p>
        </div>
      </aside>

      <div className="lg:pl-[232px]">
        <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-4 py-3 lg:hidden">
            <a href="#/" aria-label="Nexora Books public site">
              <BrandLockup size={22} wordmarkClassName="text-base" />
            </a>
            <SimulationBadge />
          </div>
          <nav
            aria-label="Marketing studio sections"
            className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden"
          >
            {NAV.map((item) => navLink(item, item.id === route.marketingTab, true, () => go(item.id)))}
          </nav>

          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Marketing studio
              </p>
              <h1 className="mt-1 font-serif text-2xl leading-tight">{active.label}</h1>
              <p className="mt-1 text-xs text-muted-foreground">{active.description}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={handleRun}>
                <PlayCircle className="size-3.5" />
                Run due now
              </Button>
              <Button size="sm" onClick={() => compose()}>
                <PenLine className="size-3.5" />
                New post
              </Button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1280px] px-4 py-5 sm:px-6">
          <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 border border-brand-amber/35 bg-brand-amber/10 px-3 py-2 text-[11px] text-[#6b5311]">
            <span className="font-mono text-[9px] uppercase tracking-[0.14em]">Demo</span>
            Publishing is simulated. Nothing is sent to LinkedIn, Instagram or any other platform.
          </div>

          {saveStatus !== 'ok' ? (
            <div className="mb-4 border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {saveStatus === 'quota'
                ? 'Browser storage is full, so the newest changes may not persist. Export a JSON backup and remove unused assets.'
                : 'The studio could not save to browser storage. Export a JSON backup before continuing.'}
            </div>
          ) : null}

          {content}
        </main>
      </div>
    </div>
  );
}

export function MarketingStudio({ route }: { route: Route }) {
  const [composerSeed, setComposerSeed] = useState<string | null>(null);
  const [composerEditId, setComposerEditId] = useState<string | null>(null);

  return (
    <MarketingProvider>
      <StudioShell
        route={route}
        composerSeed={composerSeed}
        composerEditId={composerEditId}
        setComposerSeed={setComposerSeed}
        setComposerEditId={setComposerEditId}
      />
    </MarketingProvider>
  );
}
