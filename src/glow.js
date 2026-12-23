import * as THREE from 'three/webgpu';

// A bright point with a soft halo, for lights seen from far away
export function createGlowTexture() {
  const size = 64, data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const r = Math.hypot((i % size) - 31.5, Math.floor(i / size) - 31.5) / 32;
    const v = Math.min(1, Math.exp(-r * r * 40) + 0.35 * Math.max(0, 1 - r) ** 3);
    data.set([255 * v, 255 * v, 255 * v, 255], i * 4);
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
