/**
 * Scrolls to the element named by a `#fragment`, retrying a frame at a time until it
 * lands. The target may belong to a page React has not committed yet (lazy chunks on
 * first load, or a pushState to a different marketing page).
 */
export function scrollToFragment(hash: string): void {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  let attempts = 0;
  const reveal = () => {
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (attempts++ < 60) {
      requestAnimationFrame(reveal);
    }
  };
  requestAnimationFrame(reveal);
}

/** Client-side navigation between the real marketing pages. */
export function siteNavigate(path: string): void {
  const target = new URL(path, window.location.origin);
  if (target.pathname + target.hash === window.location.pathname + window.location.hash) return;

  window.history.pushState(null, '', target.pathname + target.hash);
  window.dispatchEvent(new Event('nexora:page'));

  if (target.hash && !target.hash.startsWith('#/')) {
    scrollToFragment(target.hash);
  } else {
    window.scrollTo({ top: 0 });
  }
}
