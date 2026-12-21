import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        terrainLab: resolve(__dirname, 'terrain-lab.html'),
        webgpuLab: resolve(__dirname, 'webgpu-lab.html'),
      },
    },
  },
});
