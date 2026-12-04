import path from 'node:path';import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vitest/config';

// The hero and the invoice figure share a handful of faces. Preloading them from the
// document lets the download overlap the render-blocking stylesheet instead of waiting
// for it, which removes the font-swap layout shift Lighthouse reports on `/`.
const CRITICAL_FONT =
  /^assets\/(?:noto-serif-latin-400-(?:normal|italic)|noto-serif-latin-ext-400-normal|ibm-plex-sans-latin-(?:400|500)-normal|ibm-plex-mono-latin-500-normal)-[^/]+\.woff2$/;

function preloadCriticalFonts(): Plugin {
  return {
    name: 'nexora-preload-critical-fonts',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html'];
      if (!html || html.type !== 'asset' || typeof html.source !== 'string') return;
      const links = Object.keys(bundle)
        .filter((name) => CRITICAL_FONT.test(name))
        .map((name) => `<link rel="preload" href="/${name}" as="font" type="font/woff2" crossorigin />`)
        .join('\n    ');
      if (!links) return;
      html.source = html.source.replace('</head>', `    ${links}\n  </head>`);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadCriticalFonts()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    port: 5173,
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    // `src/**`, not `src/lib/**`. The reducer's ITC and IMS decision rules (P-126 / P-128) are tested
    // beside the reducer in src/state, and a glob that quietly skipped that folder would report a
    // green suite while never running the file at all.
    include: ['src/**/*.test.ts'],
  },
});
