import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const devHost = process.env.VITE_HOST || '127.0.0.1';

export default defineConfig({
  plugins: [react()],
  server: {
    host: devHost,
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:18420',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: devHost,
    port: 4174,
  },
});
