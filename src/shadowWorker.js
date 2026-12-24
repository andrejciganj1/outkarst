import { buildShadowTile } from './shadowTile.js';

let shafts = [];

self.onmessage = ({ data }) => {
  if (data.shafts) shafts = data.shafts;
  else self.postMessage(buildShadowTile(data.tx, data.tz, shafts));
};
