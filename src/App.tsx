import { useEffect } from 'react';
import { AdminAuthModal } from '@/components/admin/AdminAuthModal';
import { SuperAdminDashboard } from '@/components/admin/SuperAdminDashboard';
import { ErpPortal } from '@/components/erp/ErpPortal';
import { CaFirmPortal } from '@/components/firm/CaFirmPortal';
import { FrontendLandingPage } from '@/components/landing/FrontendLandingPage';
import { MarketingStudio } from '@/components/marketing/MarketingStudio';
import { ToastProvider } from '@/components/ui/Toast';
import { MARKETING_STUDIO_ENABLED } from '@/lib/features';
import { navigate, type Route } from '@/lib/route';
import { isAdminSessionLive } from '@/lib/session';
import { useAppState } from '@/state/AppStateProvider';
import { useHashRoute } from '@/state/useHashRoute';

function AdminArea({ route }: { route: Route }) {
  const state = useAppState();
  const live = isAdminSessionLive(state.adminSession, Date.now());

  if (!live) {
    return (
      <AdminAuthModal
        open
        mode="page"
        onClose={() => navigate({ area: 'landing' })}
      />
    );
  }

  return <SuperAdminDashboard adminTab={route.adminTab} />;
}

export function App() {
  const route = useHashRoute();

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [route.area, route.adminTab, route.firmTab, route.erpScreen, route.marketingTab]);

  return (
    <ToastProvider>
      {route.area === 'landing' ? <FrontendLandingPage /> : null}
      {route.area === 'erp' ? <ErpPortal route={route} /> : null}
      {route.area === 'admin' ? <AdminArea route={route} /> : null}
      {route.area === 'firm' ? <CaFirmPortal route={route} /> : null}
      {MARKETING_STUDIO_ENABLED && route.area === 'marketing' ? (
        <MarketingStudio route={route} />
      ) : null}
    </ToastProvider>
  );
}
