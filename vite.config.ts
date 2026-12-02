import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  root: 'web',
  plugins: [react()],
  resolve: { alias: { '@server': here('./server/src'), '@': here('./web/src') } },
  server: {
    port: 5277,
    strictPort: false,
    proxy: { '/api': { target: 'http://127.0.0.1:4577', changeOrigin: false } },
  },
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false },
});
