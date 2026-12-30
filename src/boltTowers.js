import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BOLT_COLOR, Bolts, shardGeometry } from './bolts.js';
import { rockBetween } from './collision.js';
import { createGlowTexture } from './glow.js';
import { Scorch } from './scorch.js';
import { SweepBeam } from './sweepBeam.js';
import { CORE_HALF, lightMaterial, rampedBase, spikeGeometry, towerMaterials } from './towerParts.js';
import { findTopSurfaceY } from './volumetricWorld.js';

// Three kinds of tower whose shots take time to arrive, all lit in lime where laser towers are red.
// Hydra: three heads take turns to spit straight bolts at where the player is going. Change direction, or take cover.
// Broken spire: shards circle a needle in pieces; a few at a time shoot out sideways, then bend round to the player. Break their
// line of sight, or turn sharply when they are close.
// Fork: a light gathers between two horns, then a beam comes down beside the player and follows them, slower than
// they walk, until they are behind something. Keep moving.
export const HYDRA = { range: 600, charge: 1.1, shots: 6, interval: 0.36, cooldown: 2.4, speed: 110 };
// blast: metres around the place where a shard lands that kill, unless rock is in between. The turning goes with the speed:
// at the same ratio, the bend stays as wide
export const SPIRE = { range: 700, charge: 1.6, shots: 3, interval: 0.45, cooldown: 8, speed: 38, turnRate: 0.66, bendRate: 1.4, coast: 0.3, life: 20, blast: 3 };
// speed: metres per second over the ground (walking is 8); start: metres beside the player.
// hide: seconds out of its sight that end the beam; it has no other end
export const FORK = { range: 420, charge: 3.2, hide: 1, cooldown: 1.5, speed: 6.8, turnRate: 0.8, start: 24, reach: 900 };
const RULES = { hydra: HYDRA, spire: SPIRE, fork: FORK };
const NAMES = { hydra: 'BLASTER TOWER', spire: 'MISSILE TOWER', fork: 'BEAM TOWER' };
const FORGET_TIME = 0.5; // Out of sight this long, and a tower stops charging
const BLIND_RANGE = 38; // Nearer than this it cannot aim: the foot of the ramp is 36m out, and the way up must not be a death trap
const DECK_RANGE = 14; // The whole deck, and the landing in front of it
const LIVE_RANGE = 1500; // Beyond this it holds still
const DRAW_RANGE = 3600;

// Ids are stored in saves. Placed where the ramp can be walked up; none in the caves, nor in the crater, whose last run is
// tuned to its laser towers (docs/WORLD-15KM.md)
export const BOLT_TOWERS = [
  { id: 'h0', kind: 'hydra', x: 280, z: 5024 },
  { id: 'h1', kind: 'hydra', x: 140, z: 4086 },
  { id: 'h2', kind: 'hydra', x: 980, z: 3431 },
  { id: 's0', kind: 'spire', x: 980, z: 2831 },
  { id: 'h3', kind: 'hydra', x: 369, z: 701 },
  { id: 's1', kind: 'spire', x: 552, z: 165 },
  { id: 'h4', kind: 'hydra', x: 140, z: -1569 },
  { id: 's2', kind: 'spire', x: 140, z: -2507 },
  { id: 'h5', kind: 'hydra', x: -420, z: -3214 },
  { id: 's3', kind: 'spire', x: 280, z: -3869 },
  { id: 'h6', kind: 'hydra', x: 980, z: -4576 },
  { id: 's4', kind: 'spire', x: -700, z: -4838 },
  // Open ground, where the beam can follow
  { id: 'f0', kind: 'fork', x: 930, z: 5480 },
  { id: 'f1', kind: 'fork', x: -610, z: 4360 },
  { id: 'f2', kind: 'fork', x: 230, z: -1820 },
  { id: 'f3', kind: 'fork', x: 160, z: -4180 },
];

const LIME = new THREE.Color(BOLT_COLOR);
const SEAM = new THREE.Color(0x4f7a16);
const HOT = new THREE.Color(0xf0ffd0);
const OFF = new THREE.Color(0x07090c);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const _z = V(0, 0, 1);
const _look = V(0, 0, 0);
const _aim = V(0, 0, 0);
const _turn = new THREE.Quaternion();
const _back = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _p = V(0, 0, 0);

// From the deck up. The lowest metres of a neck stay near the axis, so that someone on the deck can walk around them
const NECKS = [
  [V(-1.3, 0, 0.6), V(-2.6, 7, -0.5), V(-11, 15, 0), V(-12.5, 24, 3)],
  [V(0.2, 0, -1.3), V(1.6, 10, -2.5), V(-2.5, 24, -3), V(1.5, 36, 2)],
  [V(1.4, 0, 0.6), V(3, 6, 1), V(12, 10.5, 1.5), V(15, 18, 4)],
];
const MUZZLE = 4; // Metres in front of the middle of a head

function neckGeometry(points, from, to, thorny = true) {
  const curve = new THREE.CatmullRomCurve3(points), steps = 12, sides = 5;
  const geometry = new THREE.TubeGeometry(curve, steps, 1, sides, false);
  const { position } = geometry.attributes, centre = V(0, 0, 0);
  for (let i = 0; i <= steps; i++) {
    curve.getPointAt(i / steps, centre);
    for (let j = 0; j <= sides; j++) {
      const k = i * (sides + 1) + j;
      _p.fromBufferAttribute(position, k).sub(centre).multiplyScalar(from + (to - from) * (i / steps)).add(centre);
      position.setXYZ(k, _p.x, _p.y, _p.z);
    }
  }
  const thorns = [];
  for (let i = 2; thorny && i < 8; i++) {
    curve.getPointAt(i / 8, centre);
    thorns.push(spikeGeometry(centre.x, centre.y, centre.z, centre.x * 0.12, 0.6, -1, 5.6 - i * 0.4, 0.6).toNonIndexed());
  }
  return mergeGeometries([geometry.toNonIndexed(), ...thorns]);
}

function headGeometry() {
  const skull = new THREE.OctahedronGeometry(2.1);
  skull.scale(1, 0.9, 1.6);
  const jaws = [0.5, 2.1, 3.7, 5.3].map((a) => spikeGeometry(Math.cos(a) * 1.5, Math.sin(a) * 1.5, 1, Math.cos(a) * 0.55, Math.sin(a) * 0.55, 1, 5.2, 0.6));
  const horns = [-1, 1].map((s) => spikeGeometry(s * 1.2, 0.8, -1.4, s * 0.5, 0.6, -1, 5, 0.6));
  return mergeGeometries([skull, ...[...jaws, ...horns].map((g) => g.toNonIndexed())]);
}

// The needle: [radius, height, sideways, turn] of each piece, from the deck up. Only the lowest one is within reach
const PIECES = [[4.4, 11, 0, 0.1], [3.7, 11, 0.8, 0.5], [2.8, 11, -0.5, 0.9], [1.9, 17, 0.4, 1.3]];
const PIECE_GAP = 1.8;
const SHARDS = 7;
const SHARD_ORBIT = 13;
const SHARD_HEIGHT = 28; // Above the deck

// The two horns of a fork, one side of it, from the deck up: [points, width at the foot, width at the tip]. They leave the
// pillar above the heads of people on the deck, as they turn with the beam
const HORNS = [
  [[V(1, 3, 0), V(10, 7, -1), V(13.8, 16, -1), V(9, 26, 1), V(3.2, 31, 4)], 2.4, 0.1],
  [[V(11.2, 8, -1), V(17.5, 10.5, -3), V(20.5, 18.5, -4)], 1.2, 0.06],
];
const BALL_HEIGHT = 16.5; // Above the deck
const PILLAR = 4.6; // Height of what carries the horns
const MOTES = 10;

function forkGeometry() {
  const parts = [];
  for (const s of [-1, 1]) {
    for (const [points, from, to] of HORNS) parts.push(neckGeometry(points.map((p) => V(p.x * s, p.y, p.z)), from, to, false));
    for (const [x, y] of [[11.8, 12], [11.6, 17], [10, 22]]) parts.push(spikeGeometry(s * x, y, 0, -s, 0.12, 0.1, 4.2, 0.55).toNonIndexed());
  }
  return mergeGeometries(parts);
}

export class BoltTowerManager {
  constructor(scene, world, layout = BOLT_TOWERS) {
    this.world = world;
    this.towers = [];
    this.nearbyDisableTower = null;
    this.activeChargeLevel = 0; // 0..1, how much danger the player is in right now
    this.sweepNearness = 0; // 0..1, how loud the beam of a fork is
    this._ray = new THREE.Raycaster();
    this._tick = 0;
    this._beep = 0;
    this._canSee = (from, to) => this._sees(from, to, 0);
    const materials = towerMaterials();
    this.scorch = new Scorch(scene);
    this.bolts = new Bolts(scene, world, materials.body);
    this._kinds = { hydra: this._hydraParts(materials), spire: this._spireParts(materials), fork: this._forkParts(materials) };
    const glowMap = createGlowTexture();
    layout.forEach((cfg) => this.towers.push(this._build(scene, cfg, materials, glowMap)));
  }

  _hydraParts(materials) {
    const base = rampedBase(1);
    const stump = new THREE.CylinderGeometry(2.6, 3.6, 5, 7);
    stump.translate(0, base.height + 1.5, 0);
    base.solids.push({ material: materials.body, geometry: stump });
    return { ...base, necks: NECKS.map((points) => neckGeometry(points, 2.3, 0.8)), head: headGeometry(), throat: new THREE.SphereGeometry(0.95, 12, 8) };
  }

  _spireParts(materials) {
    const base = rampedBase(2);
    const pieces = PIECES.map(([radius, height, , turn], i) => {
      const geometry = new THREE.CylinderGeometry(i === PIECES.length - 1 ? 0.05 : radius - 1, radius, height, 4);
      geometry.rotateY(turn);
      return geometry;
    });
    pieces[0].translate(0, base.height + PIECES[0][1] / 2 - 0.5, 0);
    base.solids.push({ material: materials.body, geometry: pieces[0] });
    return { ...base, pieces, core: new THREE.OctahedronGeometry(1), shard: shardGeometry() };
  }

  _forkParts(materials) {
    const base = rampedBase(3);
    const pillar = new THREE.CylinderGeometry(2.4, 3.4, PILLAR + 0.5, 7);
    pillar.translate(0, base.height + PILLAR / 2 - 0.25, 0);
    base.solids.push({ material: materials.body, geometry: pillar });
    return { ...base, fork: forkGeometry(), ball: new THREE.IcosahedronGeometry(1, 2) };
  }

  _build(scene, { id, kind, x, z, y: ground }, materials, glowMap) {
    const parts = this._kinds[kind];
    const y = (ground ?? findTopSurfaceY(x, z)) - 0.5;
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const light = new THREE.Color(), seamLight = new THREE.Color();
    parts.decor ??= [
      { geometry: mergeGeometries(parts.spikes), material: materials.body },
      { geometry: mergeGeometries(parts.seams), material: materials.light, light: true },
    ];
    const add = (parent, geometry, material, shadow = true) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = shadow;
      parent.add(mesh);
      return mesh;
    };
    const solidMeshes = parts.solids.map(({ geometry, material }) => add(group, geometry, material));
    for (const part of parts.decor) add(group, part.geometry, part.material, !part.light).userData.light = seamLight;

    // A slow warning light that shows for kilometres, as on the laser towers
    const beacon = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowMap, color: BOLT_COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    scene.add(beacon);

    const tower = {
      id, kind, x, y, z, group, solidMeshes, beacon, light, seamLight, parts,
      rules: RULES[kind],
      platformY: y + parts.height + 0.9,
      shaft: { x, z, half: CORE_HALF + 0.4, bottom: y - 12, top: y + parts.height },
      emitterPos: V(x, y + parts.height + { hydra: 36, spire: SHARD_HEIGHT, fork: BALL_HEIGHT }[kind], z),
      mapColor: '#b8ff3c',
      name: NAMES[kind],
      disabled: false, state: 'IDLE', timer: 0, fired: 0, unseen: 0, posed: false, lastSeen: V(0, 0, 0),
    };
    if (kind === 'hydra') this._addHeads(tower, add, materials);
    else if (kind === 'spire') this._addNeedle(tower, add, materials);
    else this._addFork(scene, tower, add, materials, glowMap);
    scene.add(group);
    group.updateMatrixWorld(true);
    this.world.registerExtraSolids(solidMeshes, x, z, 55);
    return tower;
  }

  _addHeads(tower, add, materials) {
    const { parts, group, light } = tower;
    this._throat ??= lightMaterial();
    tower.heads = parts.necks.map((geometry, i) => {
      const neck = new THREE.Group();
      neck.position.y = parts.height;
      add(neck, geometry, materials.body);
      const head = new THREE.Group();
      head.position.copy(NECKS[i][3]);
      add(head, parts.head, materials.body);
      const throat = add(head, parts.throat, this._throat, false);
      throat.position.z = 3;
      throat.userData.light = new THREE.Color().copy(light);
      neck.add(head);
      group.add(neck);
      return { neck, head, throat, heat: 0 };
    });
  }

  _addNeedle(tower, add, materials) {
    const { parts, group, light } = tower;
    this._core ??= lightMaterial();
    let y = parts.height - 0.5 + PIECES[0][1];
    tower.pieces = [];
    PIECES.forEach(([radius, height, sideways], i) => {
      if (i > 0) {
        const core = add(group, parts.core, this._core, false); // The light in the gap below this piece
        core.position.set(sideways / 2, y + PIECE_GAP / 2, 0);
        core.scale.setScalar(radius * 0.42);
        core.userData.light = light;
        y += PIECE_GAP;
        const piece = add(group, parts.pieces[i], materials.body);
        piece.position.set(sideways, y + height / 2, 0);
        tower.pieces.push({ piece, y: piece.position.y });
        y += height;
      }
    });
    tower.shards = Array.from({ length: SHARDS }, (_, i) => {
      const mesh = add(group, parts.shard, materials.body);
      const collar = add(mesh, parts.core, this._core, false); // Brightens while the tower charges
      collar.scale.set(0.8, 0.8, 0.5);
      collar.userData.light = light;
      return { mesh, i, grown: 1 };
    });
  }

  _addFork(scene, tower, add, materials, glowMap) {
    const { parts, group } = tower;
    this._ball ??= lightMaterial();
    this._mote ??= new THREE.SpriteMaterial({
      map: glowMap, color: BOLT_COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    const top = new THREE.Group();
    top.position.y = parts.height;
    add(top, parts.fork, materials.body);
    const ball = add(top, parts.ball, this._ball, false);
    ball.userData.light = new THREE.Color();
    const motes = Array.from({ length: MOTES }, () => {
      const mote = new THREE.Sprite(this._mote);
      top.add(mote);
      return mote;
    });
    group.add(top);
    tower.fork = { top, ball, motes, yaw: 0 };
    tower.sweep = new SweepBeam(scene);
    tower.free = (pos, dir, max) => this.bolts._freeAlong({ pos, dir }, max); // No owner: its own ramp and deck stop it too
  }

  // Rock, or any other tower. skip: metres around the source that never count
  _sees(from, to, skip) {
    if (rockBetween(this.world.collision, from, to, skip)) return false;
    const solids = this.world.getExtraSolidsBetween(from, to);
    if (solids.length === 0) return true;
    const distance = _look.copy(from).sub(to).length();
    this._ray.set(to, _look.divideScalar(distance));
    this._ray.near = 0.25;
    this._ray.far = Math.max(0.25, distance - skip);
    return this._ray.intersectObjects(solids, false).length === 0;
  }

  _muzzle(t, shot, out) {
    if (t.kind === 'hydra') return t.heads[shot % 3].head.localToWorld(out.set(0, 0, MUZZLE));
    return t.shards[this._nextShard(t)].mesh.getWorldPosition(out);
  }

  // The ready shard that points most to one side as seen by the player, left and right in turn: none starts out towards
  // the player, so one sees each of them come round
  _nextShard(t) {
    const px = t.lastSeen.x - t.x, pz = t.lastSeen.z - t.z, side = t.fired % 2 ? 1 : -1;
    let best = 0, most = -Infinity;
    for (const { mesh: { position: p }, i, grown } of t.shards) {
      const across = (side * (p.x * pz - p.z * px)) / (Math.hypot(px, pz) * Math.hypot(p.x, p.z) || 1) - (grown < 1 ? 10 : 0);
      if (across > most) { most = across; best = i; }
    }
    return best;
  }

  _fire(t, player, callbacks) {
    const { rules } = t;
    const from = this._muzzle(t, t.fired, V(0, 0, 0));
    _aim.copy(t.lastSeen);
    if (t.kind === 'hydra') {
      // Between where the player is and where they will be when it arrives, so that running straight on is no way out
      const time = from.distanceTo(_aim) / rules.speed;
      _aim.addScaledVector(t.lastVelocity, time * (0.35 + Math.random() * 0.75));
      const angle = Math.random() * Math.PI * 2, off = Math.random() * 1.8;
      _aim.x += Math.cos(angle) * off;
      _aim.z += Math.sin(angle) * off;
      t.heads[t.fired % 3].heat = 1.6;
      this.bolts.launch({ from, dir: _aim.sub(from), speed: rules.speed, life: 8, owner: t });
    } else {
      const shard = t.shards[this._nextShard(t)];
      shard.grown = 0;
      _aim.copy(shard.mesh.position).setY(0).normalize(); // Straight out from the needle, and up
      _aim.y = 0.55;
      this.bolts.launch({ from, dir: _aim, speed: rules.speed, life: rules.life, turnRate: rules.turnRate, bendRate: rules.bendRate, coast: rules.coast, blast: rules.blast, owner: t });
    }
    t.fired++;
    callbacks?.onFire?.(t.kind, from.distanceTo(player.position));
  }

  _think(t, i, dt, player, head, distance, tooClose, callbacks) {
    const { rules } = t;
    t.timer += dt;
    if (t.state === 'COOLDOWN') {
      if (t.timer >= rules.cooldown) this._enter(t, 'IDLE');
      return;
    }
    const near = distance <= rules.range + (t.state === 'IDLE' ? 0 : 60) && !tooClose;
    if (t.state === 'IDLE' && (!near || ((this._tick + i) & 3) !== 0)) return;
    // The heads look in turn: what hides the player from one may not hide them from another
    const source = t.kind === 'hydra' ? t.heads[(this._tick >> 2) % 3].head.getWorldPosition(V(0, 0, 0)) : t.emitterPos;
    if (near && (t.state === 'IDLE' || (this._tick & 1) === 0)) {
      if (this._sees(source, head, 14)) {
        t.unseen = 0;
        t.lastSeen.copy(head);
        (t.lastVelocity ??= V(0, 0, 0)).copy(player.velocity);
        if (t.state === 'IDLE') {
          this._enter(t, 'CHARGING');
          callbacks?.onCharge?.(t.kind);
        }
        return;
      }
    }
    if (t.state === 'IDLE') return;
    t.unseen += dt;
    // A beam that is already out goes on to where it last saw them
    if (t.state === 'CHARGING' && (t.unseen > FORGET_TIME || !near)) this._enter(t, 'IDLE');
  }

  _enter(t, state) {
    t.state = state;
    t.timer = 0;
    if (state !== 'COOLDOWN') t.fired = 0;
    t.unseen = 0;
    if (t.sweep) {
      if (this.scorch.source === t) this.scorch.lift();
      t.sweep.hide();
      if (state === 'CHARGING') t.side = Math.random() < 0.5 ? -1 : 1;
    }
  }

  // The beam: a thin line shows where it will come down, then it creeps after the player
  _sweep(t, dt, elapsed, player, head, callbacks) {
    const { sweep, rules } = t;
    if (t.unseen < 0.1) t.feet = (t.feet ?? V(0, 0, 0)).copy(player.position);
    if (t.state === 'CHARGING') {
      const shown = (t.timer / rules.charge - 0.45) / 0.55;
      if (shown <= 0) return;
      sweep.place(t.emitterPos, t.feet, player.velocity, rules, t.side);
      sweep.trace(t.free, rules.reach);
      sweep.draw(0.05 + 0.06 * shown, 0.25 + 0.35 * shown, head);
      return;
    }
    const left = rules.hide - t.unseen;
    if (left <= 0) return this._enter(t, 'COOLDOWN');
    if (!sweep.on) {
      sweep.place(t.emitterPos, t.feet, player.velocity, rules, t.side);
      sweep.on = true;
      callbacks?.onFire?.(t.kind, t.emitterPos.distanceTo(head));
    }
    sweep.move(dt, t.feet, rules);
    sweep.trace(t.free, rules.reach);
    sweep.draw(0.85 * Math.min(1, 0.3 + t.timer * 4, 0.1 + left * 1.5), Math.min(1, left * 1.5), head);
    if (sweep.lands) this.scorch.draw(t, sweep.end, elapsed, t.emitterPos, t.free);
    else this.scorch.lift();
    const distance = sweep.distance(player.position, head);
    this.activeChargeLevel = Math.max(this.activeChargeLevel, 0.25, 1 - distance / 28);
    this.sweepNearness = Math.max(this.sweepNearness, 1 / (1 + distance / 14));
    if (!sweep.hits(distance)) return;
    this._enter(t, 'COOLDOWN');
    callbacks?.onHit?.(t.kind);
  }

  _pose(t, i, dt, elapsed) {
    const aiming = t.state === 'CHARGING' || t.state === 'FIRING';
    const k = t.posed ? 1 - Math.exp(-dt * (aiming ? 7 : 1.5)) : 1;
    const charge = t.state === 'CHARGING' ? Math.min(1, t.timer / t.rules.charge) : t.state === 'FIRING' ? 1 : 0;
    t.seamLight.copy(t.disabled ? OFF : SEAM);
    t.light.copy(t.disabled ? OFF : LIME).multiplyScalar(0.7 + 0.8 * charge);
    if (t.kind === 'hydra') {
      t.heads.forEach((h, n) => {
        const sway = t.disabled ? 0 : Math.sin(elapsed * 0.6 + i + n * 2.1) * 0.035;
        h.neck.rotation.set(t.disabled ? 0.05 : sway * 0.7, 0, sway);
        if (t.disabled) _look.set(NECKS[n][3].x * 0.05, -1, 0.5);
        else if (aiming) _look.copy(t.lastSeen).sub(h.head.getWorldPosition(_p));
        else {
          const a = Math.sin(elapsed * 0.2 + i * 2 + n * 2.6) * 1.6 + n * 2.1 + i;
          _look.set(Math.sin(a), -0.25, Math.cos(a));
        }
        _turn.setFromRotationMatrix(_m.lookAt(_look, _p.set(0, 0, 0), h.head.up)); // Upright, unlike the shortest turn from +Z
        h.head.quaternion.slerp(_turn, k);
        h.heat = Math.max(h.heat * Math.exp(-dt * 7), 0);
        const lit = h.throat.userData.light.copy(LIME).lerp(HOT, Math.min(1, h.heat));
        if (t.disabled) lit.copy(OFF);
        else lit.multiplyScalar(0.35 + 0.9 * charge + h.heat);
        h.throat.scale.setScalar(0.7 + 0.45 * charge + 0.3 * h.heat);
      });
    } else if (t.kind === 'fork') this._poseFork(t, i, k, elapsed, charge);
    else {
      const drop = t.disabled ? 1 : 0;
      t.pieces.forEach(({ piece, y }, n) => { piece.position.y += ((drop ? y - PIECE_GAP * 0.9 * (n + 1) : y + Math.sin(elapsed * 1.1 + n + i) * 0.3) - piece.position.y) * (t.posed ? 1 - Math.exp(-dt * 3) : 1); });
      for (const s of t.shards) {
        if (t.state !== 'FIRING') s.grown = Math.min(1, s.grown + dt / (t.rules.cooldown * 0.9));
        const a = (s.i / SHARDS) * Math.PI * 2 + elapsed * 0.55;
        _p.set(Math.cos(a) * SHARD_ORBIT, t.parts.height + SHARD_HEIGHT + Math.sin(s.i * 2.2) * 4, Math.sin(a) * SHARD_ORBIT);
        if (t.disabled) _p.set(Math.cos(s.i * 0.9) * 5.6, t.parts.height + 0.6, Math.sin(s.i * 0.9) * 5.6); // Fallen on the deck
        if (t.posed) s.mesh.position.lerp(_p, t.disabled ? 1 - Math.exp(-dt * 3) : 1);
        else s.mesh.position.copy(_p);
        s.mesh.scale.setScalar(Math.max(0.001, s.grown));
        _look.set(Math.cos(a), t.disabled ? 0 : 0.35 + 0.2 * charge, Math.sin(a)).normalize();
        _back.setFromUnitVectors(_z, _look);
        s.mesh.quaternion.slerp(_back, t.posed ? 1 - Math.exp(-dt * 8) : 1);
      }
    }
    t.posed = true;
  }

  _poseFork(t, i, k, elapsed, charge) {
    const { top, ball, motes } = t.fork;
    const sweeping = t.state === 'FIRING';
    if (!t.disabled) {
      let yaw = Math.sin(elapsed * 0.13 + i * 2.3) * 2 + i;
      if (t.state === 'COOLDOWN') yaw = t.fork.yaw;
      else if (charge > 0) {
        const at = sweeping ? t.sweep.aim : t.lastSeen;
        yaw = Math.atan2(at.x - t.x, at.z - t.z);
      }
      const turn = yaw - t.fork.yaw;
      t.fork.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * k;
    }
    top.rotation.y = t.fork.yaw;
    const full = sweeping ? 0.8 + 0.08 * Math.sin(elapsed * 9) : charge; // The light grows while it gathers
    ball.position.y = t.disabled ? PILLAR + 0.9 : BALL_HEIGHT;
    ball.scale.setScalar(t.disabled ? 0.9 : 0.7 + 2 * full);
    const lit = ball.userData.light;
    if (t.disabled) lit.copy(OFF);
    else lit.copy(LIME).lerp(HOT, full).multiplyScalar(0.6 + 0.9 * full);
    motes.forEach((mote, n) => {
      mote.visible = t.state === 'CHARGING' && t.timer < t.rules.charge * 0.92;
      if (!mote.visible) return;
      const far = 1 - ((t.timer * 0.9 + n / MOTES) % 1), a = n * 2.4;
      mote.position.set(Math.cos(a) * 10 * far, BALL_HEIGHT + Math.sin(a) * 9 * far, 0);
      mote.scale.setScalar(1.6 + 2.4 * (1 - far));
    });
  }

  disableNearbyTower(callbacks) {
    const t = this.nearbyDisableTower;
    if (!t || t.disabled) return false;
    t.disabled = true;
    this._enter(t, 'IDLE');
    callbacks?.onTowerDisabled?.(t);
    return true;
  }

  getSaveState() {
    return this.towers.filter((t) => t.disabled).map((t) => t.id);
  }

  loadSaveState(disabledIds) {
    const set = new Set(disabledIds || []);
    this.bolts.clear();
    this.scorch.clear();
    this.activeChargeLevel = this.sweepNearness = 0;
    for (const t of this.towers) {
      t.disabled = set.has(t.id);
      this._enter(t, 'IDLE');
      t.posed = false; // Take the new pose at once
      for (const s of t.shards ?? []) s.grown = 1;
    }
  }

  reset() {
    this.loadSaveState([]);
  }

  update(dt, elapsed, player, callbacks) {
    this._tick++;
    this.nearbyDisableTower = null;
    this.activeChargeLevel = 0;
    this.sweepNearness = 0;
    const head = player.getVisibilityPoint();
    this.towers.forEach((t, i) => {
      const distance = Math.hypot(player.position.x - t.x, player.position.z - t.z);
      const blink = Math.max(0, Math.sin(elapsed * 1.5 + i * 2.4)) ** 6;
      const { beacon } = t;
      if (t.kind === 'hydra') t.heads[1].head.localToWorld(beacon.position.set(0, 0, 3.4));
      else beacon.position.copy(t.emitterPos);
      beacon.scale.setScalar(Math.max(6, distance * 0.0075));
      if (t.fork && !t.disabled) beacon.scale.setScalar(Math.max(beacon.scale.x, 9 * t.fork.ball.scale.x)); // Its halo
      beacon.material.opacity = (t.disabled ? 0 : 0.25 + 0.65 * blink) * Math.exp(-distance / 9000);
      t.group.visible = distance < DRAW_RANGE;
      if (!t.group.visible) {
        if (t.state !== 'IDLE') this._enter(t, 'IDLE');
        return;
      }

      const tooClose = distance < BLIND_RANGE;
      if (distance < LIVE_RANGE || !t.posed) this._pose(t, i, dt, elapsed);
      if (t.disabled) return;
      if (distance < DECK_RANGE && player.position.y >= t.platformY - 2.5) this.nearbyDisableTower = t;
      this._think(t, i, dt, player, head, distance, tooClose, callbacks);
      if (t.state === 'CHARGING') {
        this.activeChargeLevel = Math.max(this.activeChargeLevel, Math.min(1, t.timer / t.rules.charge));
        if (t.timer >= t.rules.charge) this._enter(t, 'FIRING');
      }
      if (t.kind === 'fork') {
        if (t.state === 'FIRING' && tooClose) this._enter(t, 'COOLDOWN');
        else if (t.state === 'CHARGING' || t.state === 'FIRING') this._sweep(t, dt, elapsed, player, head, callbacks);
      } else if (t.state === 'FIRING') {
        this.activeChargeLevel = Math.max(this.activeChargeLevel, 0.6);
        if (tooClose) this._enter(t, 'COOLDOWN');
        else if (t.timer >= t.fired * t.rules.interval) {
          this._fire(t, player, callbacks);
          if (t.fired >= t.rules.shots) this._enter(t, 'COOLDOWN');
        }
      }
    });

    this.scorch.update(dt, elapsed);
    const nearest = this.bolts.update(dt, head, {
      feet: player.position,
      canSee: this._canSee, onHit: callbacks?.onHit, onPass: callbacks?.onPass, onImpact: callbacks?.onImpact,
    });
    // Faster beeps as a shard closes in: the player is often looking the other way
    if (nearest < Infinity) {
      this.activeChargeLevel = Math.max(this.activeChargeLevel, 1 - nearest / 260);
      this._beep -= dt;
      if (this._beep <= 0) {
        this._beep = Math.min(0.9, 0.12 + nearest / 380);
        callbacks?.onHoming?.(nearest);
      }
    } else this._beep = 0;
  }
}
