import { defineConfig } from 'vite';

// 螺钿排片系统 —— 纯前端、无运行时第三方依赖
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5180,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
});
