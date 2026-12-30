import * as THREE from 'three/webgpu';
import { max, pass, screenUV, smoothstep, vec2, vec4 } from 'three/tsl';
import { bloom } from './bloomNode.js';
import { crystalBoost } from './crystals.js';

// Light spills over around whatever is bright. Judged by the strongest colour channel, not by luminance, or the violet
// mana and the blue crystals would count as dark. FROM lies above lit rock and sky, so those keep their look.
const FROM = 0.7, FULL = 1.1, STRENGTH = 1.2, RADIUS = 0.7;
const BRIGHTEST = 4; // Or the Arbiter's beam floods the view
const CRYSTALS = 2;
const TAP = 1 / (3 * 360); // The glow is worked out on 360 lines: nine samples for each point, or small lights flicker

export function createSoftGlow(renderer, scene, camera) {
  const post = new THREE.PostProcessing(renderer);
  const color = pass(scene, camera).getTextureNode();
  let bright = vec4(0);
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      const c = color.uv(screenUV.add(vec2(x * TAP * 9 / 16, y * TAP)));
      bright = bright.add(c.mul(smoothstep(FROM, FULL, max(c.r, max(c.g, c.b)))).min(BRIGHTEST));
    }
  }
  const glowing = color.add(bloom(bright.div(9), STRENGTH, RADIUS, 0));
  // Without the glow, for weak GPUs, it is the same picture of the scene, so switching compiles next to nothing
  const show = (on) => {
    crystalBoost.value = on ? CRYSTALS : 1;
    post.outputNode = on ? glowing : color;
    post.needsUpdate = true;
  };
  show(true);
  return { show, render: () => post.render() };
}
