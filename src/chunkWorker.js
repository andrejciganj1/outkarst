import { buildVolumetricChunkData } from './terrainMath.js';

self.onmessage = (e) => {
  const { cx, cz, key, voxelSize, cellsXZ, cellsYBase } = e.data;
  const data = buildVolumetricChunkData(cx, cz, voxelSize, cellsXZ, cellsYBase, true);
  if (data) {
    self.postMessage(
      { cx, cz, key, positions: data.positions },
      [data.positions.buffer]
    );
  } else {
    self.postMessage({ cx, cz, key, positions: null });
  }
};
