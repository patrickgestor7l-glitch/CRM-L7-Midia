import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Em desenvolvimento do frontend (npm run dev:web), /api é encaminhado ao backend.
export default defineConfig({
  plugins: [react()],
  root: __dirname,
  // assetsInlineLimit 0: nada vira data: URI. A CSP do servidor só permite
  // fontes de 'self'; embutir as fontes faria o navegador bloqueá-las.
  build: { outDir: 'dist', sourcemap: true, assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
