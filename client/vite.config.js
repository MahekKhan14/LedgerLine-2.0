import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: { environment: 'jsdom', include: ['tests/**/*.test.jsx'], testTimeout: 30000, hookTimeout: 30000, css: false },
  server: { port: 5173, proxy: { '/api': 'http://localhost:4000', '/r': 'http://localhost:4000' } },
});
