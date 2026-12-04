import { useRouteSeo } from '@/lib/seo';
import type { Route } from '@/lib/route';
import { useAppState } from '@/state/AppStateProvider';

/** Keeps the document head aligned with the hash route and the signed-in state. */
export function RouteSeo({ route }: { route: Route }) {
  const state = useAppState();
  useRouteSeo(route, Boolean(state.erpSession));
  return null;
}
