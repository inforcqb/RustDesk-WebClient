import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: '/webclient2/',
  plugins: [react()],
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'libsodium-wrappers': path.resolve(
        __dirname,
        'node_modules/libsodium-wrappers/dist/modules/libsodium-wrappers.js',
      ),
    },
  },
  build: {
    outDir: process.env.WEBCLIENT_OUT_DIR ? path.resolve(process.env.WEBCLIENT_OUT_DIR) : path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'lucide-react'],
          crypto: ['libsodium-wrappers', 'protobufjs'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:21114',
      '/webclient-config': 'http://127.0.0.1:21114',
      '/ws/id': {
        target: 'ws://127.0.0.1:21118',
        ws: true,
      },
      '/ws/relay': {
        target: 'ws://127.0.0.1:21119',
        ws: true,
      },
    },
  },
});
