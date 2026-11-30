import logo from '@/assets/logo.png';

/**
 * Brand lockup for every top bar. The logo is imported (not served from
 * /public) because production builds on the VPS trace the project tree and a
 * public/ directory makes Turbopack follow the shared data symlink outside the
 * release root, which fails the build.
 */
export function Brand({ name }: { name: React.ReactNode }) {
  return (
    <span className="brand">
      <img src={logo.src} alt="" width={22} height={22} className="brand-mark" />
      {name}
    </span>
  );
}