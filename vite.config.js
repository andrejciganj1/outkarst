import { defineConfig } from 'vite';
import { resolve } from 'path';

// Three.js r170 BloomNode imports PostProcessingUtils from 'three' instead of 'three/webgpu'
const fixThreeR170TslDisplayPlugin = {
  name: 'fix-three-r170-tsl-display',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === 'three' && importer && importer.includes('tsl/display')) {
      return resolve(__dirname, 'node_modules/three/build/three.webgpu.js');
    }
    return null;
  },
};

export default defineConfig({
  base: './',
  plugins: [fixThreeR170TslDisplayPlugin],
  optimizeDeps: {
    exclude: ['three/addons/tsl/display/BloomNode.js'],
  },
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
