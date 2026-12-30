import { defineConfig } from 'vite';
import { resolve } from 'path';
import { screenshots } from './tools/screenshots.mjs';

export default defineConfig({
  base: './',
  plugins: [screenshots()],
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
