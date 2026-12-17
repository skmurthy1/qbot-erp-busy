import { lazy, Suspense, useEffect } from 'react';
import { RouteSeo } from '@/components/RouteSeo';
import { ToastProvider } from '@/components/ui/Toast';
import { UpdateBanner } from '@/components/ui/UpdateBanner';
import { MARKETING_STUDIO_ENABLED } from '@/lib/features';
import { scrollToFragment } from '@/lib/siteNav';
import { useHashRoute } from '@/state/useHashRoute';

const FrontendLandingPage = lazy(() =>
  import('@/components/landing/FrontendLandingPage').then((module) => ({
    default: module.FrontendLandingPage,
  })),
);
const ErpPortal = lazy(() =>
  import('@/components/erp/ErpPortal').then((module) => ({ default: module.ErpPortal })),
);
const AdminPortal = lazy(() =>
  import('@/components/admin/AdminPortal').then((module) => ({ default: module.AdminPortal })),
);
const CaFirmPortal = lazy(() =>
  import('@/components/firm/CaFirmPortal').then((module) => ({ default: module.CaFirmPortal })),
);
const MarketingStudio = lazy(() =>
  import('@/components/marketing/MarketingStudio').then((module) => ({
    default: module.MarketingStudio,
  })),
);

function RouteFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen items-center justify-center bg-background"
    >
      <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
        Loading workspace…
      </span>
    </div>
  );
}

export function App() {
  const route = useHashRoute();

  useEffect(() => {
    // A fragment (e.g. /product#gst) targets a spot on the page, including on a
    // direct load where the lazy chunk lands after this effect first runs.
    const { hash } = window.location;
    if (route.area === 'landing' && hash && !hash.startsWith('#/')) {
      scrollToFragment(hash);
      return;
    }
    window.scrollTo({ top: 0 });
  }, [
    route.area,
    route.sitePage,
    route.adminTab,
    route.firmTab,
    route.erpScreen,
    route.marketingTab,
  ]);

  return (
    <ToastProvider>
      <UpdateBanner />
      <RouteSeo route={route} />
      <Suspense fallback={<RouteFallback />}>
        {route.area === 'landing' ? <FrontendLandingPage sitePage={route.sitePage} /> : null}
        {route.area === 'erp' ? <ErpPortal route={route} /> : null}
        {route.area === 'admin' ? <AdminPortal route={route} /> : null}
        {route.area === 'firm' ? <CaFirmPortal route={route} /> : null}
        {MARKETING_STUDIO_ENABLED && route.area === 'marketing' ? (
          <MarketingStudio route={route} />
        ) : null}
      </Suspense>
    </ToastProvider>
  );
}
