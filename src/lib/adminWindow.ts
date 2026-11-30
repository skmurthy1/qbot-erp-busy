import { navigate, toHash, type AdminTab } from './route';

export const ADMIN_WINDOW_NAME = 'nexora-admin-console';
export const ADMIN_WINDOW_FEATURES =
  'popup=yes,width=1440,height=920,left=80,top=60,resizable=yes,scrollbars=yes';

export function adminConsoleUrl(tab: AdminTab = 'clients'): string {
  const url = new URL(window.location.href);
  url.hash = toHash({ area: 'admin', adminTab: tab });
  return url.toString();
}

export function openAdminConsole(tab: AdminTab = 'clients'): Window | null {
  const opened = window.open(adminConsoleUrl(tab), ADMIN_WINDOW_NAME, ADMIN_WINDOW_FEATURES);

  if (!opened) {
    navigate({ area: 'admin', adminTab: tab });
    return null;
  }

  opened.focus();
  return opened;
}
