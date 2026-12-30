import * as THREE from 'three/webgpu';
import { max, pass, smoothstep, uniform } from 'three/tsl';
import { bloom } from './bloomNode.js';
import { crystalBoost } from './crystals.js';

// Trial, only with ?glow=<strength>: light spills over around whatever is bright. Judged by the strongest colour
// channel, not by luminance, or the blue crystals and the violet mana would count as dark.
const FROM = 0.7, FULL = 1.1, RADIUS = 0.7, CRYSTALS = 2;

export function createSoftGlow(renderer, scene, camera, amount) {
  const post = new THREE.PostProcessing(renderer);
  crystalBoost.value = CRYSTALS;
  const color = pass(scene, camera).getTextureNode();
  const from = uniform(FROM), full = uniform(FULL), strength = uniform(amount);
  const bright = color.mul(smoothstep(from, full, max(color.r, max(color.g, color.b)))).min(4); // The Arbiter's beam must not flood the view
  const glow = bloom(bright, 1, RADIUS, 0);
  post.outputNode = color.add(glow.mul(strength));
  return { render: () => post.render(), strength, from, full, glow, boost: crystalBoost };
}
