import { useEffect, useState } from 'react';
import { resolveRoute, type Route } from '@/lib/route';

/** Public pages live at real paths; app areas still use the hash. */
export function useHashRoute(): Route {
  const [route, setRoute] = useState<Route>(() =>
    resolveRoute(window.location.pathname, window.location.hash),
  );

  useEffect(() => {
    const sync = () => setRoute(resolveRoute(window.location.pathname, window.location.hash));
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    // history.pushState does not fire an event, so page links announce themselves.
    window.addEventListener('nexora:page', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
      window.removeEventListener('nexora:page', sync);
    };
  }, []);

  return route;
}
