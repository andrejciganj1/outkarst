import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addHaze } from './haze.js';

// What all towers share: a square shaft with a ramp winding up it, thorns on its corners and light in its cracks.
// A laser tower has four flights, one for each side; the others have fewer and carry something else on the deck.
export const FLIGHT_RISE = 6; // Metres; ~23 degrees
export const CORE_HALF = 7;
export const RAMP_WIDTH = 4.2;
export const RAMP_MIDDLE = CORE_HALF + RAMP_WIDTH * 0.5; // From the axis to the middle of the ramp
const RAMP_RUN = CORE_HALF * 2; // Exact span between corner landings
const ENTRY_LENGTH = 26;
const ENTRY_SLOPE = 0.26; // ~15 deg easy walk-on slope

const _up = new THREE.Vector3(0, 1, 0);

let _materials = null;
export function towerMaterials() {
  const solid = (options) => addHaze(new THREE.MeshStandardNodeMaterial({ flatShading: true, ...options }));
  return _materials ??= {
    body: solid({ color: 0x1d1f29, roughness: 0.5, metalness: 0.2, shadowSide: THREE.DoubleSide }),
    ramp: solid({ color: 0x343743, roughness: 0.75, metalness: 0.2, shadowSide: THREE.DoubleSide }), // The way up is a little lighter than the rest
    deck: solid({ color: 0x272a35, roughness: 0.6, metalness: 0.25 }),
    light: addHaze(lightMaterial()),
  };
}

// Glows in the colour each mesh has in userData.light
export function lightMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({ fog: false });
  material.colorNode = uniform(new THREE.Color()).onObjectUpdate(({ object }) => object.userData.light);
  return material;
}

// A thorn with its foot at (x, y, z), pointing along (dx, dy, dz)
export function spikeGeometry(x, y, z, dx, dy, dz, length, width) {
  const geometry = new THREE.ConeGeometry(width, length, 4);
  geometry.translate(0, length / 2, 0);
  const turn = new THREE.Quaternion().setFromUnitVectors(_up, new THREE.Vector3(dx, dy, dz).normalize());
  return geometry.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), turn, new THREE.Vector3(1, 1, 1)));
}

export function rampedBase(flights) {
  const height = flights * FLIGHT_RISE;
  const R = RAMP_MIDDLE;
  const rampLen = Math.hypot(RAMP_RUN, FLIGHT_RISE);
  const slope = Math.atan2(FLIGHT_RISE, RAMP_RUN);
  const parts = { body: [], ramp: [], deck: [] };
  const box = (kind, w, h, d, x, y, z, rotY = 0, rotZ = 0) => {
    const geometry = new THREE.BoxGeometry(w, h, d);
    geometry.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, rotY, rotZ, 'YXZ')).setPosition(x, y, z));
    parts[kind].push(geometry);
  };
  const sides = [
    { x: 0, z: R, rotY: 0, landX: R, landZ: R },               // South: SW -> SE
    { x: R, z: 0, rotY: Math.PI / 2, landX: R, landZ: -R },    // East:  SE -> NE
    { x: 0, z: -R, rotY: Math.PI, landX: -R, landZ: -R },      // North: NE -> NW
    { x: -R, z: 0, rotY: -Math.PI / 2, landX: -R, landZ: R },  // West:  NW -> SW
  ].slice(0, flights);

  box('body', CORE_HALF * 2, height + 11, CORE_HALF * 2, 0, height * 0.5 - 6.5, 0); // Ends inside the deck: level with it, the two flicker
  box('deck', CORE_HALF * 2 + 0.8, 1.4, CORE_HALF * 2 + 0.8, 0, height - 0.7, 0);
  box('deck', RAMP_WIDTH + 0.8, 1.2, RAMP_WIDTH + 0.8, -R, -0.6, R);
  sides.forEach(({ x, z, rotY, landX, landZ }, s) => {
    const y = s * FLIGHT_RISE;
    box('ramp', rampLen + 0.6, 1.1, RAMP_WIDTH + 0.6, x, y + FLIGHT_RISE * 0.5 - 0.45, z, rotY, slope);
    box('deck', RAMP_WIDTH + 0.8, 1.2, RAMP_WIDTH + 0.8, landX, y + FLIGHT_RISE - 0.64, landZ); // Just below the decks it overlaps
  });
  // Beside the last landing, clear of the last flight: over the flight it is a step nobody can walk up
  let bridge = [-CORE_HALF + 3.2, R - 0.5];
  for (let f = 4; f > flights; f--) bridge = [-bridge[1], bridge[0]];
  box('deck', RAMP_WIDTH + 2, 1.4, RAMP_WIDTH + 2, bridge[0], height - 0.72, bridge[1]);
  box('ramp', ENTRY_LENGTH, 2, RAMP_WIDTH + 0.8,
    -R - RAMP_WIDTH * 0.5 - Math.cos(ENTRY_SLOPE) * ENTRY_LENGTH * 0.5 + 0.5, -Math.sin(ENTRY_SLOPE) * ENTRY_LENGTH * 0.5 - 0.6, R, 0, ENTRY_SLOPE);

  // Not solid: thorns out of the outer corners of the ramp, out of the player's way
  const spikes = [], seams = [];
  const edge = R + RAMP_WIDTH * 0.5;
  sides.forEach(({ landX, landZ }, s) => {
    const sx = Math.sign(landX), sz = Math.sign(landZ), y = (s + 1) * FLIGHT_RISE - 1;
    spikes.push(
      spikeGeometry(sx * edge, y, sz * edge, sx, 0.55, sz, 9, 0.85),
      spikeGeometry(sx * edge, y - 0.4, sz * (edge - 1.6), sx, 0.15, sz * 0.4, 6, 0.6),
      spikeGeometry(sx * (edge - 1.6), y - 0.4, sz * edge, sx * 0.4, 0.15, sz, 6, 0.6),
    );
  });
  const m = new THREE.Matrix4();
  // Light through a crack along the outside of each flight, which also shows the way up
  sides.forEach(({ x, z, rotY }, s) => {
    const geometry = new THREE.BoxGeometry(rampLen - 3, 0.14, 0.1);
    geometry.rotateZ(slope);
    geometry.translate(0, s * FLIGHT_RISE + FLIGHT_RISE / 2 - 0.5, RAMP_WIDTH / 2 + 0.3);
    seams.push(geometry.applyMatrix4(m.makeRotationY(rotY).setPosition(x, 0, z)));
  });
  // Broken slits in the walls
  for (let side = 0; side < 4; side++) {
    for (const [x, y, length] of [[-3.1, 4, 9], [-2.7, 14.5, 7], [2.2, 8.5, 6], [2.6, 17, 8]]) {
      if (y + length / 2 > height) continue;
      const geometry = new THREE.BoxGeometry(0.16, length, 0.1);
      geometry.rotateZ(x * 0.012);
      geometry.translate(x, y, CORE_HALF);
      seams.push(geometry.applyMatrix4(m.makeRotationY((side * Math.PI) / 2)));
    }
  }

  const materials = towerMaterials();
  return {
    height, spikes, seams,
    solids: ['body', 'ramp', 'deck'].map((kind) => ({ material: materials[kind], geometry: mergeGeometries(parts[kind]) })),
  };
}
