import { AdminAuthModal } from '@/components/admin/AdminAuthModal';
import { SuperAdminDashboard } from '@/components/admin/SuperAdminDashboard';
import { navigate, type Route } from '@/lib/route';
import { isAdminSessionLive } from '@/lib/session';
import { useAppState } from '@/state/AppStateProvider';

export function AdminPortal({ route }: { route: Route }) {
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
