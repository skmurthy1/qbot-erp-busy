import path from 'node:path';import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
            { name: 'vendor', test: /node_modules[\\/]/ },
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
