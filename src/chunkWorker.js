import { buildVolumetricChunkData } from './terrainMath.js';

self.onmessage = (e) => {
  const { lod, cx, cz, key, voxelSize, cellsXZ, cellsYBase } = e.data;
  const data = buildVolumetricChunkData(cx, cz, voxelSize, cellsXZ, cellsYBase);
  if (data) {
    self.postMessage(
      { lod, cx, cz, key, positions: data.positions, colors: data.colors },
      [data.positions.buffer, data.colors.buffer]
    );
  } else {
    self.postMessage({ lod, cx, cz, key, positions: null, colors: null });
  }
};
