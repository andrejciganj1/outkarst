import * as THREE from 'three/webgpu';
import { dot, max, normalView, positionViewDirection, pow, vec3 } from 'three/tsl';
import { createGlowTexture } from './glow.js';

export const START_STAMINA = 0.4; // Of a full bar
export const MANA_FOR_FULL = 14; // Two for each kind of terrain
export const MANA_FOR_CLIMBING = 2; // The first four can be reached on foot
export const MANA_FOR_HOOK = 5; // With climbing
const PICKUP_RADIUS = 3.5;
const FLOAT = 1.7; // Above the ground
const DRAW_RANGE = 3500;
const MOTES = 5;

// Three in each kind of terrain, y is the ground. All can be reached and left on foot or by climbing, are clear of the
// towers, and within the Arbiter's reach lie in its shadow. Ids are stored in saves.
export const MANA_SITES = [
  { id: 'm0', region: 'shelves', x: 258, y: 1562.8, z: 7160 },
  { id: 'm1', region: 'shelves', x: -856, y: 1242.1, z: 6301 },
  { id: 'm2', region: 'shelves', x: 897, y: 1142.6, z: 5599 },
  { id: 'm3', region: 'warm', x: -498, y: 1124.8, z: 4602 },
  { id: 'm4', region: 'warm', x: 698, y: 1009.8, z: 3598 },
  { id: 'm5', region: 'warm', x: -898, y: 984.5, z: 3598 },
  { id: 'm18', region: 'caves', x: 148, y: 611.5, z: 2203 }, // Under the opening of the great hall
  { id: 'm19', region: 'caves', x: -936, y: 542.6, z: 2171 },
  { id: 'm20', region: 'caves', x: 872, y: 616.9, z: 2333 },
  { id: 'm6', region: 'spires', x: 52, y: 589.9, z: 1000 },
  { id: 'm7', region: 'spires', x: -713, y: 554.4, z: 925 },
  { id: 'm8', region: 'spires', x: 918, y: 593.1, z: 120 },
  { id: 'm9', region: 'arches', x: -631, y: 620.5, z: -905 },
  { id: 'm10', region: 'arches', x: 497, y: 443.1, z: -1703 },
  { id: 'm11', region: 'arches', x: -1001, y: 370.2, z: -2499 },
  { id: 'm12', region: 'dunes', x: 719, y: 375.8, z: -3248 },
  { id: 'm13', region: 'dunes', x: -346, y: 432, z: -4184 },
  { id: 'm14', region: 'dunes', x: 1000, y: 397.3, z: -4884 },
  { id: 'm15', region: 'crater', x: -884, y: 242, z: -6569 },
  { id: 'm16', region: 'crater', x: 876, y: 219.1, z: -6686 },
  { id: 'm17', region: 'crater', x: 1105, y: 198.4, z: -7875 },
];

export const maxStaminaFor = (count) => START_STAMINA + (1 - START_STAMINA) * Math.min(1, count / MANA_FOR_FULL);

// How much the veins in the player's hands glow, 0..1. They are first seen when climbing starts, and are dark then.
export const manaLightFor = (count) => Math.min(1, Math.max(0, count - MANA_FOR_CLIMBING) / (MANA_FOR_FULL - MANA_FOR_CLIMBING));

// Glowing orbs that raise the player's stamina bar for good
export class ManaField {
  constructor(scene, player) {
    this.player = player;
    const facing = max(dot(normalView, positionViewDirection), 0);
    const orbMat = new THREE.MeshBasicNodeMaterial({ fog: false });
    orbMat.colorNode = vec3(0.32, 0.12, 0.85).add(vec3(0.9, 0.75, 1).mul(pow(facing, 3)));
    const orbGeo = new THREE.SphereGeometry(0.5, 20, 14);
    const moteGeo = new THREE.SphereGeometry(0.07, 8, 6);
    const moteMat = new THREE.MeshBasicMaterial({ color: 0xe6d6ff });
    const glow = createGlowTexture();

    this.orbs = MANA_SITES.map((site, i) => {
      const group = new THREE.Group();
      group.position.set(site.x, site.y + FLOAT, site.z);
      const motes = Array.from({ length: MOTES }, () => new THREE.Mesh(moteGeo, moteMat));
      group.add(new THREE.Mesh(orbGeo, orbMat), ...motes);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glow, color: 0x9a63ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      group.add(halo);
      scene.add(group);
      return { ...site, group, motes, halo, phase: i * 1.7, taken: false };
    });
    this.reset();
  }

  get count() {
    return this.picked.length;
  }

  // Where to go back to when stuck: the last one collected, or null for the start
  get last() {
    return this.picked.at(-1) ?? null;
  }

  // The closest one still there, or null when more would not help
  get nearest() {
    if (this.count >= MANA_FOR_FULL) return null;
    const { position } = this.player;
    let best = null, bestDistance = Infinity;
    for (const orb of this.orbs) {
      const distance = orb.taken ? Infinity : orb.group.position.distanceTo(position);
      if (distance < bestDistance) { best = orb; bestDistance = distance; }
    }
    return best;
  }

  _apply() {
    this.player.canClimb = this.count >= MANA_FOR_CLIMBING;
    this.player.canHook = this.count >= MANA_FOR_HOOK;
    this.player.maxStamina = maxStaminaFor(this.count);
    this.player.manaLight = manaLightFor(this.count);
    this.player.stamina = Math.min(this.player.stamina, this.player.maxStamina);
  }

  getSaveState() {
    return this.picked.map((orb) => orb.id);
  }

  // Saves from before there was mana had climbing and the hook, and may stand where those are needed
  loadSaveState(ids = MANA_SITES.slice(0, MANA_FOR_HOOK).map((site) => site.id)) {
    this.picked = [...new Set(ids)].map((id) => this.orbs.find((orb) => orb.id === id)).filter(Boolean); // In order
    for (const orb of this.orbs) orb.taken = this.picked.includes(orb);
    this._apply();
  }

  reset() {
    this.loadSaveState([]);
  }

  update(dt, elapsed, onPickup) {
    const { position } = this.player;
    for (const orb of this.orbs) {
      const { group, motes, halo } = orb;
      const flat = Math.hypot(position.x - orb.x, position.z - orb.z);
      group.visible = !orb.taken && flat < DRAW_RANGE;
      if (!group.visible) continue;
      const t = elapsed + orb.phase;
      group.position.y = orb.y + FLOAT + Math.sin(t * 1.6) * 0.2;
      motes.forEach((mote, i) => {
        const a = t * (1.1 + i * 0.23) + i * 1.3, tilt = i * 1.1;
        mote.position.set(Math.cos(a), Math.sin(a) * Math.sin(tilt), Math.sin(a) * Math.cos(tilt)).multiplyScalar(0.95);
      });
      halo.scale.setScalar(Math.max(4.5, flat * 0.012) * (1 + 0.08 * Math.sin(t * 3))); // Still a point of light from far away
      halo.material.opacity = 0.85 * Math.min(1, 1.2 - flat / DRAW_RANGE);
      if (flat < PICKUP_RADIUS && Math.abs(position.y - orb.y) < 4) {
        orb.taken = true;
        this.picked.push(orb);
        group.visible = false;
        this._apply();
        this.player.stamina = this.player.maxStamina;
        this.player.staminaExhausted = false;
        onPickup?.(this.count);
      }
    }
  }
}

const _view = new THREE.Vector3();

// Where to draw the pointer, in fractions of the screen: on the target, or at the edge with the angle towards it
export function pointerPlace(target, camera, marginX = 0.18, marginY = 0.22) { // Margins clear of the minimap and the bars
  _view.copy(target).applyMatrix4(camera.matrixWorldInverse);
  const behind = _view.z > -0.1;
  const depth = Math.max(0.1, Math.abs(_view.z));
  const { elements } = camera.projectionMatrix;
  let x = (_view.x * elements[0]) / depth, y = (_view.y * elements[5]) / depth;
  if (behind) y = -Math.abs(y) - 1; // Along the bottom, on the side to turn to
  const limitX = 1 - marginX * 2, limitY = 1 - marginY * 2;
  const over = Math.max(Math.abs(x) / limitX, Math.abs(y) / limitY);
  const outside = behind || over > 1;
  if (outside) { x /= over; y /= over; }
  return { x: 0.5 + x / 2, y: 0.5 - y / 2, outside, angle: Math.atan2(-y, x) };
}
