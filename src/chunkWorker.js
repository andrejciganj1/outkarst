import { buildCollisionChunks } from './terrainMath.js';

self.onmessage = (e) => {
  const [chunk] = buildCollisionChunks(e.data.cx, e.data.cz);
  self.postMessage(chunk, chunk.positions ? [chunk.positions.buffer] : []);
};
