import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [vue()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL('./renderer/main.js', import.meta.url)),
      name: 'ProfileDashboard',
      formats: ['iife'],
      fileName: () => 'dashboard.js',
      cssFileName: 'dashboard',
    },
  },
});

