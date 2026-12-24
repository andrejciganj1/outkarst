import * as THREE from 'three/webgpu';
import {
  attribute, cameraProjectionMatrix, clamp, cross, dot, float, max, normalize, normalView, positionViewDirection, pow, smoothstep, uniform, uv, varying, vec4,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rockAlong, rockBetween } from './collision.js';
import { Crown } from './crown.js';
import { createGlowTexture } from './glow.js';
import { addHaze } from './haze.js';
import { findTopSurfaceY } from './volumetricWorld.js';

export const TOWER_RANGE = 1000; // 1.0 km laser engagement range
const CHARGE_TRACK_TIME = 0.65;  // tracks player while warning laser charges
const CHARGE_LOCK_TIME = 0.55;   // aim locks in place so player can dodge/duck!
const TOTAL_CHARGE_TIME = CHARGE_TRACK_TIME + CHARGE_LOCK_TIME; // 1.2s total telegraph
const FIRE_DURATION = 0.30;
const COOLDOWN_DURATION = 1.85;
const BLAST_HIT_RADIUS = 2.4;
const BEAM_SEGMENT_HIT_RADIUS = 1.15;

// The eye on top is a small Arbiter: a black core with one opening, and the same crown (in the Arbiter's metres)
const EYE_SCALE = 1 / 62;
// High enough and with spikes short enough that none reaches the deck, whichever way it looks, nor the head of someone on it
const EYE_ABOVE_DECK = 10;
const EYE_SPIKES = 0.28;
const EYE_LIVE_RANGE = 1500; // Beyond this it holds still
const EYE_IDLE = new THREE.Color(0xff9a45);
const EYE_ANGRY = new THREE.Color(0xff2414);
const EYE_OFF = new THREE.Color(0x0c2630);
const _z = new THREE.Vector3(0, 0, 1);
const _look = new THREE.Vector3();
const _gaze = new THREE.Quaternion();

// Laser towers from the start to the Sanctum. Ids are stored in saves.
const TOWER_LAYOUT = [
  { id: 't0', x: 150, z: 6830 },
  { id: 't1', x: -486, z: 6097 },
  { id: 't2', x: 610, z: 5971 },
  { id: 't3', x: -933, z: 5387 },
  { id: 't5', x: -90, z: 4464 },
  { id: 't6', x: 1122, z: 4253 },
  { id: 't7', x: -693, z: 4088 },
  { id: 't8', x: 501, z: 3239 },
  { id: 't10', x: 1126, z: 2164 },
  { id: 't11', x: -650, z: 2250 },
  { id: 't12', x: -1649, z: 1591 },
  { id: 't13', x: -61, z: 713 },
  { id: 't14', x: 1082, z: 651 },
  { id: 't16', x: 103, z: -343 },
  { id: 't17', x: -420, z: -1200 },
  { id: 't18', x: 1140, z: -1450 },
  { id: 't20', x: -940, z: -2327 },
  { id: 't21', x: -180, z: -2653 },
  { id: 't22', x: 780, z: -3650 },
  { id: 't24', x: 240, z: -4600 },
  { id: 't26', x: 620, z: -5830 },
  { id: 't27', x: -430, z: -6560 },
  // Denser towards the Arbiter: the sand, then the gaps in the rim and the crater floor
  { id: 't28', x: 561, z: -883 },
  { id: 't29', x: -1239, z: -803 },
  { id: 't30', x: -147, z: -3885 },
  { id: 't31', x: -709, z: -3582 },
  { id: 't32', x: 1263, z: -4070 },
  { id: 't33', x: -686, z: -4259 },
  { id: 't34', x: 1056, z: -5423 },
  { id: 't35', x: -718, z: -6190 },
  { id: 't36', x: 19, z: -6593 },
  { id: 't37', x: 1381, z: -6953 },
  { id: 't38', x: -1448, z: -7297 },
  { id: 't39', x: 1313, z: -8269 },
  { id: 't40', x: -838, z: -6889 },
  { id: 't41', x: 755, z: -6851 },
];

// A beam is a ribbon turned towards the camera. Beams are aimed at the player's eyes, so a plain cylinder would fill
// half the screen; this one is never wider than a small angle, nor thinner than about a pixel far away.
const BEAM_HALF_STEPS = 24;
const BEAM_GLOW = 4; // Width of the glow, in beam widths

function createBeamGeometry() {
  const position = [], index = [];
  for (let i = -BEAM_HALF_STEPS; i <= BEAM_HALF_STEPS; i++) {
    const t = i / BEAM_HALF_STEPS;
    position.push(t, -1, 0, t, 0, 0, t, 1, 0); // The middle row keeps the bright line straight where the ribbon tapers
    if (i < BEAM_HALF_STEPS) {
      const v = (i + BEAM_HALF_STEPS) * 3;
      for (const k of [v, v + 1]) index.push(k, k + 3, k + 1, k + 1, k + 3, k + 4);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

// Works in view space, with the camera at 0: world coordinates in the thousands make a beam that passes close by wobble
function createBeamMaterial() {
  const beam = {
    from: uniform(new THREE.Vector3()), to: uniform(new THREE.Vector3()),
    radius: uniform(0.05), color: uniform(new THREE.Color()), opacity: uniform(0),
  };
  const place = attribute('position', 'vec3');
  const span = beam.to.sub(beam.from);
  const length = max(span.length(), 0.01);
  const dir = span.div(length);
  // Steps are packed closely around the point nearest to the camera, where the width changes fastest
  const nearest = clamp(dot(beam.from.negate(), dir), 0, length);
  const along = clamp(nearest.add(place.x.mul(place.x).mul(place.x).mul(length)), 0, length);
  const center = beam.from.add(dir.mul(along));
  const toCamera = center.negate();
  const distance = max(toCamera.length(), 0.01);
  const width = clamp(beam.radius, distance.mul(0.0011), distance.mul(beam.radius.mul(0.02).add(0.0014)));
  const side = normalize(cross(dir, toCamera).add(1e-5));

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  material.vertexNode = cameraProjectionMatrix.mul(vec4(center.add(side.mul(place.y).mul(width).mul(BEAM_GLOW)), 1));
  const across = varying(place.y.abs());
  const core = float(1).sub(smoothstep(0.6 / BEAM_GLOW, 1.4 / BEAM_GLOW, across));
  const glow = pow(float(1).sub(across), 2).mul(0.35);
  material.colorNode = beam.color.add(core.mul(0.1));
  material.opacityNode = max(core, glow).mul(beam.opacity).mul(smoothstep(0.4, 3, varying(distance)));
  return { material, beam };
}

export class LaserTowerManager {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.towers = [];
    this._tmpDir = new THREE.Vector3();
    this._tmpTarget = new THREE.Vector3();
    this._losRaycaster = new THREE.Raycaster();
    this._losTick = 0;

    this.nearbyDisableTower = null; // Tower the player is currently standing on top of to disable
    this.activeChargeLevel = 0;     // Highest charge level 0..1 among towers targeting player

    this._buildTowers();
  }

  _buildTowers() {
    const towerMat = addHaze(new THREE.MeshStandardNodeMaterial({
      color: 0x1d1f29,
      roughness: 0.5,
      metalness: 0.2,
      flatShading: true,
      shadowSide: THREE.DoubleSide,
    }));

    const rampMat = addHaze(new THREE.MeshStandardNodeMaterial({
      color: 0x343743, // The way up is a little lighter than the rest
      roughness: 0.75,
      metalness: 0.2,
      flatShading: true,
      shadowSide: THREE.DoubleSide,
    }));

    const platformMat = addHaze(new THREE.MeshStandardNodeMaterial({
      color: 0x272a35,
      roughness: 0.6,
      metalness: 0.25,
      flatShading: true,
    }));

    // Shared geometries across all towers (20x less GPU memory & faster boot!)
    const height = 24;
    const coreHalf = 7.0;
    const rampWidth = 4.2;
    const rampRun = coreHalf * 2; // 14.0m exact span between corner landings!
    const rampRise = height / 4;  // 6.0m per side (~23 deg gentle slope)
    const rampLen = Math.hypot(rampRun, rampRise);
    const rampSlopeAngle = Math.atan2(rampRise, rampRun);
    const R = coreHalf + rampWidth * 0.5; // 9.1m centerline radius
    const entryLen = 26;
    const entrySlope = 0.26; // ~15 deg easy walk-on slope

    const beamGeo = createBeamGeometry();

    const shaftGeo = new THREE.BoxGeometry(coreHalf * 2, height + 11, coreHalf * 2); // Ends inside the deck: level with it, the two flicker
    const topDeckGeo = new THREE.BoxGeometry(coreHalf * 2 + 0.8, 1.4, coreHalf * 2 + 0.8);
    const landingGeo = new THREE.BoxGeometry(rampWidth + 0.8, 1.2, rampWidth + 0.8);
    const rampGeo = new THREE.BoxGeometry(rampLen + 0.6, 1.1, rampWidth + 0.6);
    const topBridgeGeo = new THREE.BoxGeometry(rampWidth + 2.0, 1.4, rampWidth + 2.0);
    const entryRampGeo = new THREE.BoxGeometry(entryLen, 2.0, rampWidth + 0.8);
    const eye = this._eyeParts();
    const impactGeo = new THREE.SphereGeometry(1.15, 10, 10);
    const beaconGlow = createGlowTexture();

    const sides = [
      { x: 0, z: R, rotY: 0, landX: R, landZ: R },               // Flight 0 (South): SW -> SE
      { x: R, z: 0, rotY: Math.PI / 2, landX: R, landZ: -R },    // Flight 1 (East):  SE -> NE
      { x: 0, z: -R, rotY: Math.PI, landX: -R, landZ: -R },      // Flight 2 (North): NE -> NW
      { x: -R, z: 0, rotY: -Math.PI / 2, landX: -R, landZ: R },  // Flight 3 (West):  NW -> SW Top
    ];

    // The solid parts are the same on every tower, so they are built once and merged into one mesh per material
    const solidParts = new THREE.Group();
    {
      const group = solidParts;
      // 1. Solid central tower shaft (14m x 14m)
      const shaft = new THREE.Mesh(shaftGeo, towerMat);
      shaft.position.y = height * 0.5 - 6.5;
      group.add(shaft);

      // 2. Top lookout platform
      const topDeck = new THREE.Mesh(topDeckGeo, platformMat);
      topDeck.position.y = height - 0.7;
      group.add(topDeck);

      // 3. Clean, non-overlapping 4-sided Exterior Spiral Ramp
      const startLanding = new THREE.Mesh(landingGeo, platformMat);
      startLanding.position.set(-R, -0.6, R);
      group.add(startLanding);

      for (let s = 0; s < 4; s++) {
        const sd = sides[s];
        const segBaseY = s * rampRise;

        const ramp = new THREE.Mesh(rampGeo, rampMat);
        ramp.position.set(sd.x, segBaseY + rampRise * 0.5 - 0.45, sd.z);
        ramp.rotation.order = 'YXZ';
        ramp.rotation.y = sd.rotY;
        ramp.rotation.z = rampSlopeAngle;
            group.add(ramp);

        const landing = new THREE.Mesh(landingGeo, platformMat);
        landing.position.set(sd.landX, segBaseY + rampRise - 0.64, sd.landZ); // Just below the decks it overlaps
            group.add(landing);
      }

      const topBridge = new THREE.Mesh(topBridgeGeo, platformMat);
      // Beside the last landing, clear of the last flight: over the flight it is a step nobody can walk up
      topBridge.position.set(-coreHalf + 3.2, height - 0.72, R - 0.5);
      group.add(topBridge);

      const entryRamp = new THREE.Mesh(entryRampGeo, rampMat);
      entryRamp.position.set(
        -R - rampWidth * 0.5 - Math.cos(entrySlope) * entryLen * 0.5 + 0.5,
        -Math.sin(entrySlope) * entryLen * 0.5 - 0.6,
        R
      );
      entryRamp.rotation.z = entrySlope;
      group.add(entryRamp);
    }
    const decor = this._decor(towerMat, { height, coreHalf, R, rampWidth, rampRise, rampRun, rampSlopeAngle, sides });
    const solids = [towerMat, rampMat, platformMat].map((material) => {
      const parts = solidParts.children.filter((mesh) => mesh.material === material);
      return { material, geometry: mergeGeometries(parts.map((mesh) => { mesh.updateMatrix(); return mesh.geometry.clone().applyMatrix4(mesh.matrix); })) };
    });

    for (let i = 0; i < TOWER_LAYOUT.length; i++) {
      const cfg = TOWER_LAYOUT[i];
      const baseY = findTopSurfaceY(cfg.x, cfg.z) - 0.5;

      const group = new THREE.Group();
      group.position.set(cfg.x, baseY, cfg.z);
      const solidMeshes = solids.map(({ geometry, material }) => {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        return mesh;
      });

      const seamLight = new THREE.Color(); // Goes out when the tower is disabled
      for (const { geometry, material, shadow } of decor) {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = mesh.receiveShadow = shadow;
        mesh.userData.light = seamLight;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
      }

      // 4. The eye: laser emitter and what the player disables
      const eyeGroup = new THREE.Group();
      eyeGroup.position.y = height + EYE_ABOVE_DECK;
      eyeGroup.scale.setScalar(EYE_SCALE);
      eyeGroup.add(new THREE.Mesh(eye.coreGeo, towerMat));
      const crown = new Crown(eyeGroup, { haze: true, reach: EYE_SPIKES });
      crown.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 700);
      crown.mesh.frustumCulled = true;
      const aperture = new THREE.Group();
      const lens = new THREE.Mesh(eye.lensGeo, eye.lensMat);
      lens.position.z = 156;
      lens.userData.light = new THREE.Color();
      aperture.add(lens, new THREE.Mesh(eye.funnelGeo, eye.funnelMat));
      eyeGroup.add(aperture);
      group.add(eyeGroup);

      // Its glow, a slow warning light that shows for kilometres: something of known size, by which to judge the distance
      const beacon = new THREE.Sprite(new THREE.SpriteMaterial({
        map: beaconGlow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      beacon.position.set(cfg.x, baseY + height + EYE_ABOVE_DECK, cfg.z);
      this.scene.add(beacon);

      // 5. Thin High-Energy Laser Beam Mesh
      const { material: beamMat, beam } = createBeamMaterial();
      const beamMesh = new THREE.Mesh(beamGeo, beamMat);
      beamMesh.frustumCulled = false; // Its shape is only known to the shader
      beamMesh.visible = false;
      const emitterPos = new THREE.Vector3(cfg.x, baseY + height + EYE_ABOVE_DECK, cfg.z);
      const beamEnd = new THREE.Vector3();
      beamMesh.onBeforeRender = (_renderer, _scene, camera) => {
        beam.from.value.copy(emitterPos).applyMatrix4(camera.matrixWorldInverse);
        beam.to.value.copy(beamEnd).applyMatrix4(camera.matrixWorldInverse);
      };
      this.scene.add(beamMesh);

      const impactMat = new THREE.MeshBasicNodeMaterial({
        color: 0xff5533, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      });
      const impactOpacity = uniform(0);
      impactMat.opacityNode = pow(max(dot(normalView, positionViewDirection), 0), 2).mul(impactOpacity); // Soft edge
      const impactMesh = new THREE.Mesh(impactGeo, impactMat);
      impactMesh.visible = false;
      this.scene.add(impactMesh);

      this.scene.add(group);
      group.updateMatrixWorld(true);

      // Register tower meshes spatially (only checked for collision when player is within 55m!)
      this.world.registerExtraSolids(solidMeshes, cfg.x, cfg.z, 55);

      this.towers.push({
        id: cfg.id,
        x: cfg.x,
        y: baseY,
        z: cfg.z,
        emitterPos,
        beamEnd,
        platformY: baseY + height + 0.9,
        shaft: { x: cfg.x, z: cfg.z, half: coreHalf + 0.4, bottom: baseY - 12, top: baseY + height }, // What hides the player on the minimap
        group,
        crown,
        aperture,
        lens,
        seamLight,
        gaze: new THREE.Quaternion(),
        alarm: 0,
        clench: 0,
        eyeSet: false,
        beacon,
        beamMesh,
        beam,
        impactMesh,
        impactMat,
        impactOpacity,
        disabled: false,
        state: 'IDLE', // 'IDLE' | 'CHARGING' | 'LOCKED_AIM' | 'FIRING' | 'COOLDOWN'
        timer: 0,
        aimPoint: new THREE.Vector3(),
        aimSpread: new THREE.Vector3(),
        leadTime: 0,
        hitThisShot: false,
      });
    }
  }

  _eyeParts() {
    const light = uniform(new THREE.Color()).onObjectUpdate(({ object }) => object.userData.light);
    const r = uv().sub(0.5).length().mul(2);
    const lensMat = new THREE.MeshBasicNodeMaterial({ fog: false });
    lensMat.colorNode = light.mul(smoothstep(1, 0.55, r)).add(light.mul(smoothstep(0.5, 0.1, r)).mul(1.5));
    const funnelGeo = new THREE.CylinderGeometry(136, 113, 120, 16, 1, true);
    funnelGeo.rotateX(Math.PI / 2);
    funnelGeo.translate(0, 0, 212);
    return {
      coreGeo: new THREE.OctahedronGeometry(150, 0),
      lensGeo: new THREE.CircleGeometry(112, 24),
      lensMat,
      funnelGeo,
      funnelMat: addHaze(new THREE.MeshStandardNodeMaterial({ color: 0x07080c, roughness: 0.55, metalness: 0.5, side: THREE.DoubleSide })),
    };
  }

  // Horns, thorns and glowing seams. Not solid: all of it is out of the player's way
  _decor(material, { height, coreHalf, R, rampWidth, rampRise, rampRun, rampSlopeAngle, sides }) {
    const spikes = [], seams = [];
    const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
    const spike = (x, y, z, dx, dy, dz, length, width) => {
      const geometry = new THREE.ConeGeometry(width, length, 4);
      geometry.translate(0, length / 2, 0);
      q.setFromUnitVectors(up, dir.set(dx, dy, dz).normalize());
      spikes.push(geometry.applyMatrix4(m.compose(new THREE.Vector3(x, y, z), q, one)));
    };
    // Around the deck, except on the corner where the ramp arrives
    const h = coreHalf - 0.5;
    for (const [x, z] of [[h, h], [h, -h], [-h, -h]]) {
      spike(x, height - 1, z, x * 0.05, 1, z * 0.05, 17, 1.1);
      spike(x, height - 1, z, x * 0.13, 1, z * 0.05, 9, 0.8);
      spike(x, height - 1, z, x * 0.05, 1, z * 0.13, 7, 0.8);
    }
    // Out of the outer corners of the ramp
    const edge = R + rampWidth * 0.5;
    sides.forEach(({ landX, landZ }, s) => {
      const sx = Math.sign(landX), sz = Math.sign(landZ), y = (s + 1) * rampRise - 1;
      spike(sx * edge, y, sz * edge, sx, 0.55, sz, 9, 0.85);
      spike(sx * edge, y - 0.4, sz * (edge - 1.6), sx, 0.15, sz * 0.4, 6, 0.6);
      spike(sx * (edge - 1.6), y - 0.4, sz * edge, sx * 0.4, 0.15, sz, 6, 0.6);
    });
    // Light through a crack along the outside of each flight, which also shows the way up
    sides.forEach(({ x, z, rotY }, s) => {
      const geometry = new THREE.BoxGeometry(Math.hypot(rampRun, rampRise) - 3, 0.14, 0.1);
      geometry.rotateZ(rampSlopeAngle);
      geometry.translate(0, s * rampRise + rampRise / 2 - 0.5, rampWidth / 2 + 0.3);
      seams.push(geometry.applyMatrix4(m.makeRotationY(rotY).setPosition(x, 0, z)));
    });
    // Broken slits in the walls
    for (let side = 0; side < 4; side++) {
      for (const [x, y, length] of [[-3.1, 4, 9], [-2.7, 14.5, 7], [2.2, 8.5, 6], [2.6, 17, 8]]) {
        const geometry = new THREE.BoxGeometry(0.16, length, 0.1);
        geometry.rotateZ(x * 0.012);
        geometry.translate(x, y, coreHalf);
        seams.push(geometry.applyMatrix4(m.makeRotationY((side * Math.PI) / 2)));
      }
    }
    const seamMat = new THREE.MeshBasicNodeMaterial();
    seamMat.colorNode = uniform(new THREE.Color()).onObjectUpdate(({ object }) => object.userData.light);
    addHaze(seamMat);
    return [
      { geometry: mergeGeometries(spikes), material, shadow: true },
      { geometry: mergeGeometries(seams), material: seamMat, shadow: false },
    ];
  }

  // Turns the eye: idle it sweeps the land, it stares at whoever it aims at, and droops once disabled
  _updateEye(t, i, dt, elapsed, player, horizDist, onTower) {
    if (horizDist > EYE_LIVE_RANGE && t.eyeSet) return;
    const aiming = t.state === 'CHARGING' || t.state === 'LOCKED_AIM' || t.state === 'FIRING';
    if (t.disabled) _look.set(0.7, -0.34, 0.2);
    else if (aiming) _look.copy(t.aimPoint).sub(t.emitterPos);
    else if (onTower) {
      // Over the head of someone on the deck: its spikes would be in their face
      _look.copy(player.position).sub(t.emitterPos).setY(0);
      _look.y = _look.length() * 6 + 3;
    } else {
      const a = Math.sin(elapsed * 0.17 + i * 2.1) * 2.4 + i;
      _look.set(Math.sin(a), -0.22, Math.cos(a));
    }
    _gaze.setFromUnitVectors(_z, _look.normalize());
    const k = t.eyeSet ? 1 - Math.exp(-dt * (aiming ? 9 : 1.6)) : 1;
    t.gaze.slerp(_gaze, k);
    const alarm = !aiming ? 0 : t.state === 'FIRING' ? 1 : Math.min(1, t.timer / TOTAL_CHARGE_TIME);
    t.alarm += (alarm - t.alarm) * (t.eyeSet ? 1 - Math.exp(-dt * 10) : 1);
    t.clench += ((onTower && !t.disabled ? 1 : 0) - t.clench) * (1 - Math.exp(-dt * 3)); // Spikes drawn in, out of the way
    t.aperture.quaternion.copy(t.gaze);
    const { light } = t.lens.userData;
    if (t.disabled) light.copy(EYE_OFF);
    else light.lerpColors(EYE_IDLE, EYE_ANGRY, Math.min(1, t.alarm * 1.5)).multiplyScalar(1.1 + 1.6 * t.alarm);
    t.seamLight.setHex(t.disabled ? 0x07090c : 0xb8401a);
    t.crown.update(dt, elapsed + i * 7, t.gaze, t.disabled ? 0 : Math.max(t.alarm, t.clench), t.disabled ? EYE_OFF : light);
    t.eyeSet = true;
  }

  /**
   * True 3D volumetric LOS check: ANY overhang, natural bridge, tunnel roof,
   * Swiss-cheese cliff, ridge, Sanctum pylon, or other Laser Tower blocks targeting!
   */
  _hasLineOfSight(emitterPos, targetPos) {
    const dir = this._tmpDir.copy(targetPos).sub(emitterPos);
    const dist = dir.length();
    if (dist < 4) return true;
    dir.divideScalar(dist);

    if (rockBetween(this.world.collision, emitterPos, targetPos, 14)) return false;

    const solids = this.world.getExtraSolidsBetween(emitterPos, targetPos);
    if (solids.length > 0 && dist > 18) {
      const toEmitter = this._tmpTarget.copy(dir).negate();
      this._losRaycaster.set(targetPos, toEmitter);
      this._losRaycaster.near = 0.25;
      this._losRaycaster.far = dist - 15;
      if (this._losRaycaster.intersectObjects(solids, false).length > 0) {
        return false;
      }
    }
    return true;
  }

  _clipBeamEnd(emitterPos, targetPos, outEnd, extendToTerrain = false) {
    const dir = this._tmpDir.copy(targetPos).sub(emitterPos);
    const dist = dir.length();
    if (dist < 1) {
      outEnd.copy(targetPos);
      return;
    }
    dir.divideScalar(dist);
    const maxMarch = extendToTerrain ? TOWER_RANGE + 350 : dist;
    const hitDist = rockAlong(this.world.collision, emitterPos, dir, 14, maxMarch);
    const finalDist = hitDist > 0 ? hitDist : maxMarch;
    outEnd.copy(emitterPos).addScaledVector(dir, finalDist);
  }

  disableNearbyTower(callbacks) {
    if (!this.nearbyDisableTower || this.nearbyDisableTower.disabled) return false;
    const t = this.nearbyDisableTower;
    t.disabled = true;
    t.state = 'IDLE';
    t.timer = 0;
    t.beamMesh.visible = false;
    t.impactMesh.visible = false;
    if (callbacks?.onTowerDisabled) callbacks.onTowerDisabled(t);
    return true;
  }

  getSaveState() {
    return this.towers.filter((t) => t.disabled).map((t) => t.id);
  }

  loadSaveState(disabledIds) {
    const set = new Set(disabledIds || []);
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      t.disabled = set.has(t.id);
      t.state = 'IDLE';
      t.timer = 0;
      t.beamMesh.visible = false;
      t.impactMesh.visible = false;
      t.eyeSet = t.crown.started = false; // Take the new pose at once
      t.clench = t.alarm = 0;
    }
  }

  reset() {
    this.loadSaveState([]);
  }

  update(dt, elapsed, player, callbacks) {
    this._losTick++;
    this.nearbyDisableTower = null;
    this.activeChargeLevel = 0;
    const playerVis = player.getVisibilityPoint();

    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      const horizDist = Math.hypot(player.position.x - t.x, player.position.z - t.z);

      // The glow sits in the opening, so it is brightest when the eye looks this way. Never smaller than about two
      // pixels, but dimmer with distance.
      const blink = Math.max(0, Math.sin(elapsed * 1.5 + i * 2.4)) ** 6;
      _look.set(0, 0, 1).applyQuaternion(t.gaze);
      t.beacon.position.copy(t.emitterPos).addScaledVector(_look, 3.6);
      const seen = Math.max(0, _look.dot(this._tmpDir.copy(playerVis).sub(t.emitterPos).normalize())) ** 3;
      t.beacon.scale.setScalar(Math.max(4 + 5 * t.alarm, horizDist * 0.0075));
      t.beacon.material.color.setHex(t.disabled ? 0x3aa6cc : t.alarm > 0.3 ? 0xff3018 : 0xff6a30);
      t.beacon.material.opacity = (t.disabled ? 0.12 : Math.min(1, 0.1 + 0.6 * blink + 0.7 * seen)) * Math.exp(-horizDist / 9000);

      // Distance-cull far towers (> 3.5 km) for 60fps performance
      const visible = horizDist < 3600;
      t.group.visible = visible;
      if (!visible) {
        t.beamMesh.visible = false;
        t.impactMesh.visible = false;
        continue;
      }

      // Tower cannot shoot straight down onto its own top platform or exterior climb ramp!
      const onTowerRamp = horizDist < 16 && player.position.y > t.y + 3;
      this._updateEye(t, i, dt, elapsed, player, horizDist, onTowerRamp);
      if (t.disabled) continue;

      // Check if player climbed onto the top deck right next to the disable console!
      if (horizDist < 9.5 && player.position.y >= t.platformY - 2.5) {
        this.nearbyDisableTower = t;
      }

      if (t.state === 'IDLE') {
        t.beamMesh.visible = false;
        t.impactMesh.visible = false;
        // Stagger IDLE LOS raymarches across 4 frames (~66ms latency, 4x less CPU cost near multiple towers)
        if (horizDist <= TOWER_RANGE && !onTowerRamp && ((this._losTick + i) & 3) === 0) {
          if (this._hasLineOfSight(t.emitterPos, playerVis)) {
            t.state = 'CHARGING';
            t.timer = 0;
            t.hitThisShot = false;
            // Random predictive lead + spread around the player so moving blindly can still walk into a shot!
            t.leadTime = 0.15 + Math.random() * 0.55;
            const spreadAng = Math.random() * Math.PI * 2;
            const spreadRad = Math.random() * 3.8;
            t.aimSpread.set(
              Math.cos(spreadAng) * spreadRad,
              (Math.random() - 0.5) * 0.8,
              Math.sin(spreadAng) * spreadRad
            );
            t.aimPoint.copy(playerVis).add(t.aimSpread);
            if (callbacks?.onLaserChargeStart) callbacks.onLaserChargeStart();
          }
        }
      } else if (t.state === 'CHARGING') {
        t.timer += dt;
        // Track predicted player path + random offset during initial charge; cancel if player ducks into cover!
        if (horizDist > TOWER_RANGE + 60 || onTowerRamp || !this._hasLineOfSight(t.emitterPos, playerVis)) {
          t.state = 'IDLE';
          t.beamMesh.visible = false;
          t.impactMesh.visible = false;
          continue;
        }
        this._tmpTarget
          .copy(playerVis)
          .addScaledVector(player.velocity, t.leadTime)
          .add(t.aimSpread);
        t.aimPoint.lerp(this._tmpTarget, Math.min(1, dt * 8));

        const frac = t.timer / TOTAL_CHARGE_TIME;
        if (frac > this.activeChargeLevel) this.activeChargeLevel = frac;

        // Razor-thin crimson targeting laser extending cleanly through the air to terrain (no giant floating ball!)
        this._orientBeam(t, t.aimPoint, 0.03 + frac * 0.045, 0.42 + frac * 0.45, 0xff2b3c, true);
        t.impactMesh.visible = false;

        if (t.timer >= CHARGE_TRACK_TIME) {
          // Lock the aim point in place for the final 0.55s so an attentive player can react and dodge!
          t.state = 'LOCKED_AIM';
        }
      } else if (t.state === 'LOCKED_AIM') {
        t.timer += dt;
        const frac = Math.min(1, t.timer / TOTAL_CHARGE_TIME);
        if (frac > this.activeChargeLevel) this.activeChargeLevel = frac;

        // Thin pulsing locked targeting beam extending cleanly to terrain
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 34);
        this._orientBeam(t, t.aimPoint, 0.06 + pulse * 0.04, 0.68 + pulse * 0.28, 0xff6644, true);
        t.impactMesh.visible = false;

        if (t.timer >= TOTAL_CHARGE_TIME) {
          t.state = 'FIRING';
          t.timer = 0;
          if (callbacks?.onLaserFire) callbacks.onLaserFire();
        }
      } else if (t.state === 'FIRING') {
        t.timer += dt;
        const fade = Math.max(0, 1 - t.timer / FIRE_DURATION);
        // Crisp, thin high-energy plasma lance extending cleanly to the terrain impact surface
        this._orientBeam(t, t.aimPoint, 0.24 * fade + 0.05, 0.96 * fade, 0xfff0dd, true);
        t.impactMesh.visible = true;
        t.impactMesh.scale.setScalar(0.75 * fade + 0.22);
        t.impactMat.color.setHex(0xffaa66);
        t.impactOpacity.value = 0.88 * fade;

        // Check both impact zone AND beam shaft throughout the active discharge so you can't run through it!
        if (!t.hitThisShot && fade > 0.25) {
          const beamEnd = this._tmpTarget; // already clipped by _orientBeam
          const distFromBlast = playerVis.distanceTo(beamEnd);
          const distFromBeam = this._pointToSegmentDist(playerVis, t.emitterPos, beamEnd);
          if (
            (distFromBlast < BLAST_HIT_RADIUS || distFromBeam < BEAM_SEGMENT_HIT_RADIUS) &&
            this._hasLineOfSight(t.emitterPos, playerVis)
          ) {
            t.hitThisShot = true;
            if (callbacks?.onLaserHitPlayer) callbacks.onLaserHitPlayer();
          }
        }

        if (t.timer >= FIRE_DURATION) {
          t.state = 'COOLDOWN';
          t.timer = 0;
          t.beamMesh.visible = false;
          t.impactMesh.visible = false;
          t.impactMat.color.setHex(0xff5533);
        }
      } else if (t.state === 'COOLDOWN') {
        t.timer += dt;
        if (t.timer >= COOLDOWN_DURATION) {
          t.state = 'IDLE';
          t.timer = 0;
        }
      }
    }
  }

  _pointToSegmentDist(p, a, b) {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;
    const lenSq = abx * abx + aby * aby + abz * abz;
    if (lenSq < 0.0001) return Math.hypot(apx, apy, apz);
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lenSq));
    return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
  }

  _orientBeam(tower, targetPos, radius, opacity, colorHex, extendToTerrain = false) {
    this._clipBeamEnd(tower.emitterPos, targetPos, this._tmpTarget, extendToTerrain);
    const { beam } = tower;
    tower.beamMesh.visible = true;
    tower.beamEnd.copy(this._tmpTarget);
    beam.radius.value = radius;
    beam.color.value.setHex(colorHex);
    beam.opacity.value = opacity;
    tower.impactMesh.position.copy(this._tmpTarget);
  }
}
