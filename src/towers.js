import * as THREE from 'three/webgpu';
import { findTopSurfaceY, raymarchWorldDensity } from './volumetricWorld.js';

export const TOWER_RANGE = 1000; // 1.0 km laser engagement range
const CHARGE_TRACK_TIME = 0.65;  // tracks player while warning laser charges
const CHARGE_LOCK_TIME = 0.55;   // aim locks in place so player can dodge/duck!
const TOTAL_CHARGE_TIME = CHARGE_TRACK_TIME + CHARGE_LOCK_TIME; // 1.2s total telegraph
const FIRE_DURATION = 0.30;
const COOLDOWN_DURATION = 1.85;
const BLAST_HIT_RADIUS = 2.4;
const BEAM_SEGMENT_HIT_RADIUS = 1.15;

// 28 strategically placed Laser Towers across the 20km continent!
const TOWER_LAYOUT = [
  { id: 't0', x: 85, z: 9720 },     // First sentinel guarding the Alpine descent
  { id: 't1', x: -520, z: 8950 },
  { id: 't2', x: 640, z: 8420 },
  { id: 't3', x: -1150, z: 7850 },
  { id: 't4', x: 180, z: 7350 },
  { id: 't5', x: -180, z: 6420 },   // Red-Rock Canyon guardian
  { id: 't6', x: 1120, z: 6100 },
  { id: 't7', x: -920, z: 5450 },
  { id: 't8', x: 540, z: 4850 },
  { id: 't9', x: -420, z: 4150 },
  { id: 't10', x: 1280, z: 3650 },
  { id: 't11', x: 160, z: 3150 },
  { id: 't12', x: -1080, z: 2550 },
  { id: 't13', x: -380, z: 1850 },  // Shattered Highlands sentries
  { id: 't14', x: 760, z: 1250 },
  { id: 't15', x: -860, z: 520 },
  { id: 't16', x: 340, z: -150 },
  { id: 't17', x: -320, z: -850 },
  { id: 't18', x: 1140, z: -1450 },
  { id: 't19', x: 420, z: -2150 },
  { id: 't20', x: -940, z: -2750 },
  { id: 't21', x: -180, z: -3450 },
  { id: 't22', x: 780, z: -4150 },
  { id: 't23', x: -640, z: -4750 },
  { id: 't24', x: 240, z: -5450 },
  { id: 't25', x: -820, z: -6150 },
  { id: 't26', x: 560, z: -6850 },
  { id: 't27', x: -240, z: -7650 },
];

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
    const towerMat = new THREE.MeshStandardMaterial({
      color: 0x22252e,
      roughness: 0.72,
      metalness: 0.35,
      flatShading: true,
      shadowSide: THREE.DoubleSide,
    });

    const rampMat = new THREE.MeshStandardMaterial({
      color: 0x3b404d,
      roughness: 0.85,
      metalness: 0.2,
      flatShading: true,
      shadowSide: THREE.DoubleSide,
    });

    const platformMat = new THREE.MeshStandardMaterial({
      color: 0x2d323e,
      roughness: 0.78,
      metalness: 0.25,
      flatShading: true,
    });

    // Shared geometries across all 28 towers (20x less GPU memory & faster boot!)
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

    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    beamGeo.rotateX(Math.PI / 2);
    beamGeo.translate(0, 0, 0.5);

    const shaftGeo = new THREE.BoxGeometry(coreHalf * 2, height + 12, coreHalf * 2);
    const topDeckGeo = new THREE.BoxGeometry(coreHalf * 2 + 0.8, 1.4, coreHalf * 2 + 0.8);
    const landingGeo = new THREE.BoxGeometry(rampWidth + 0.8, 1.2, rampWidth + 0.8);
    const rampGeo = new THREE.BoxGeometry(rampLen + 0.6, 1.1, rampWidth + 0.6);
    const railGeo = new THREE.BoxGeometry(rampLen + 0.2, 0.16, 0.16);
    const postGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
    const topBridgeGeo = new THREE.BoxGeometry(rampWidth + 2.0, 1.4, rampWidth + 2.0);
    const entryRampGeo = new THREE.BoxGeometry(entryLen, 2.0, rampWidth + 0.8);
    const entryMarkerGeo = new THREE.OctahedronGeometry(0.9, 0);
    const entryMarkerMat = new THREE.MeshBasicMaterial({ color: 0x8ee4ff });
    const coreGeo = new THREE.OctahedronGeometry(2.3, 0);
    const antennaGeo = new THREE.CylinderGeometry(0.25, 0.7, 14, 6);
    const spireMat = new THREE.MeshStandardMaterial({
      color: 0x1b1e28,
      roughness: 0.6,
      metalness: 0.5,
    });
    const impactGeo = new THREE.SphereGeometry(1.15, 10, 10);

    const sides = [
      { x: 0, z: R, rotY: 0, landX: R, landZ: R },               // Flight 0 (South): SW -> SE
      { x: R, z: 0, rotY: Math.PI / 2, landX: R, landZ: -R },    // Flight 1 (East):  SE -> NE
      { x: 0, z: -R, rotY: Math.PI, landX: -R, landZ: -R },      // Flight 2 (North): NE -> NW
      { x: -R, z: 0, rotY: -Math.PI / 2, landX: -R, landZ: R },  // Flight 3 (West):  NW -> SW Top
    ];

    for (let i = 0; i < TOWER_LAYOUT.length; i++) {
      const cfg = TOWER_LAYOUT[i];
      const baseY = findTopSurfaceY(cfg.x, cfg.z) - 0.5;

      const group = new THREE.Group();
      group.position.set(cfg.x, baseY, cfg.z);

      // 1. Solid central tower shaft (14m x 14m)
      const shaft = new THREE.Mesh(shaftGeo, towerMat);
      shaft.position.y = height * 0.5 - 6;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      group.add(shaft);

      // 2. Top lookout platform
      const topDeck = new THREE.Mesh(topDeckGeo, platformMat);
      topDeck.position.y = height - 0.7;
      topDeck.castShadow = true;
      topDeck.receiveShadow = true;
      group.add(topDeck);

      // 3. Clean, non-overlapping 4-sided Exterior Spiral Ramp
      const startLanding = new THREE.Mesh(landingGeo, platformMat);
      startLanding.position.set(-R, -0.6, R);
      startLanding.castShadow = true;
      startLanding.receiveShadow = true;
      group.add(startLanding);

      for (let s = 0; s < 4; s++) {
        const sd = sides[s];
        const segBaseY = s * rampRise;

        const ramp = new THREE.Mesh(rampGeo, rampMat);
        ramp.position.set(sd.x, segBaseY + rampRise * 0.5 - 0.45, sd.z);
        ramp.rotation.order = 'YXZ';
        ramp.rotation.y = sd.rotY;
        ramp.rotation.z = rampSlopeAngle;
        ramp.castShadow = true;
        ramp.receiveShadow = true;
        group.add(ramp);

        const rail = new THREE.Mesh(railGeo, towerMat);
        const railOut = rampWidth * 0.48;
        const railDirX = Math.sin(sd.rotY);
        const railDirZ = Math.cos(sd.rotY);
        rail.position.set(
          sd.x + railDirX * railOut,
          segBaseY + rampRise * 0.5 + 0.95,
          sd.z + railDirZ * railOut
        );
        rail.rotation.order = 'YXZ';
        rail.rotation.y = sd.rotY;
        rail.rotation.z = rampSlopeAngle;
        group.add(rail);

        for (let p = -1; p <= 1; p++) {
          const along = p * (rampRun * 0.32);
          const postX = sd.x + Math.cos(sd.rotY) * along + railDirX * railOut;
          const postZ = sd.z - Math.sin(sd.rotY) * along + railDirZ * railOut;
          const postY = segBaseY + rampRise * (0.5 + p * 0.32) + 0.45;
          const post = new THREE.Mesh(postGeo, towerMat);
          post.position.set(postX, postY, postZ);
          group.add(post);
        }

        const landing = new THREE.Mesh(landingGeo, platformMat);
        landing.position.set(sd.landX, segBaseY + rampRise - 0.6, sd.landZ);
        landing.castShadow = true;
        landing.receiveShadow = true;
        group.add(landing);
      }

      const topBridge = new THREE.Mesh(topBridgeGeo, platformMat);
      topBridge.position.set(-coreHalf + 0.5, height - 0.7, coreHalf - 0.5);
      topBridge.castShadow = true;
      topBridge.receiveShadow = true;
      group.add(topBridge);

      const entryRamp = new THREE.Mesh(entryRampGeo, rampMat);
      entryRamp.position.set(
        -R - rampWidth * 0.5 - Math.cos(entrySlope) * entryLen * 0.5 + 0.5,
        -Math.sin(entrySlope) * entryLen * 0.5 - 0.6,
        R
      );
      entryRamp.rotation.z = entrySlope;
      entryRamp.castShadow = true;
      entryRamp.receiveShadow = true;
      group.add(entryRamp);

      const entryMarker = new THREE.Mesh(entryMarkerGeo, entryMarkerMat);
      entryMarker.position.set(-R - 3.5, 1.8, R + rampWidth * 0.5 + 0.5);
      group.add(entryMarker);

      // 4. Laser Emitter Core / Disable Console
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0xff2a3c,
        emissive: 0xff1e2d,
        emissiveIntensity: 2.2,
        roughness: 0.2,
        flatShading: true,
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.position.y = height + 4.2;
      group.add(coreMesh);

      const antenna = new THREE.Mesh(antennaGeo, spireMat);
      antenna.position.y = height + 10;
      group.add(antenna);

      // 5. Thin High-Energy Laser Beam Mesh
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0xff2233,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const beamMesh = new THREE.Mesh(beamGeo, beamMat);
      beamMesh.position.set(cfg.x, baseY + height + 4.2, cfg.z);
      beamMesh.visible = false;
      this.scene.add(beamMesh);

      const impactMat = new THREE.MeshBasicMaterial({
        color: 0xff5533,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const impactMesh = new THREE.Mesh(impactGeo, impactMat);
      impactMesh.visible = false;
      this.scene.add(impactMesh);

      this.scene.add(group);
      group.updateMatrixWorld(true);

      // Register tower meshes spatially (only checked for collision when player is within 55m!)
      const meshesToIndex = [];
      group.traverse((child) => {
        if (child.isMesh && child !== coreMesh && child !== antenna && child !== entryMarker) {
          child.matrixAutoUpdate = false;
          child.updateMatrix();
          meshesToIndex.push(child);
        }
      });
      this.world.registerExtraSolids(meshesToIndex, cfg.x, cfg.z, 55);

      this.towers.push({
        id: cfg.id,
        x: cfg.x,
        y: baseY,
        z: cfg.z,
        emitterPos: new THREE.Vector3(cfg.x, baseY + height + 4.2, cfg.z),
        platformY: baseY + height + 0.9,
        group,
        coreMesh,
        coreMat,
        beamMesh,
        beamMat,
        impactMesh,
        impactMat,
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

  /**
   * True 3D volumetric LOS check: ANY overhang, natural bridge, tunnel roof,
   * Swiss-cheese cliff, ridge, Sanctum pylon, or other Laser Tower blocks targeting!
   */
  _hasLineOfSight(emitterPos, targetPos) {
    const dir = this._tmpDir.copy(targetPos).sub(emitterPos);
    const dist = dir.length();
    if (dist < 4) return true;
    dir.divideScalar(dist);

    const maxDist = dist - 1.2;
    const hit = raymarchWorldDensity(emitterPos, dir, 14, maxDist, null);
    if (hit >= 0) return false;

    const solids = this.world.getExtraSolidsNear(targetPos.x, targetPos.z, 30);
    if (solids.length > 0 && dist > 18) {
      const toEmitter = this._tmpTarget.copy(dir).negate();
      this._losRaycaster.set(targetPos, toEmitter);
      this._losRaycaster.near = 0.25;
      this._losRaycaster.far = Math.min(dist - 15, 140);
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
    const hitDist = raymarchWorldDensity(emitterPos, dir, 14, maxMarch, null);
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
    t.coreMat.color.setHex(0x6ad8ff);
    t.coreMat.emissive.setHex(0x1f88b8);
    t.coreMat.emissiveIntensity = 0.85;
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
      if (t.disabled) {
        t.coreMat.color.setHex(0x6ad8ff);
        t.coreMat.emissive.setHex(0x1f88b8);
        t.coreMat.emissiveIntensity = 0.85;
      } else {
        t.coreMat.color.setHex(0xff2a3c);
        t.coreMat.emissive.setHex(0xff1e2d);
        t.coreMat.emissiveIntensity = 2.2;
      }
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

      // Distance-cull far towers (> 3.5 km) for 60fps performance
      const visible = horizDist < 3600;
      t.group.visible = visible;
      if (!visible) {
        t.beamMesh.visible = false;
        t.impactMesh.visible = false;
        continue;
      }

      // Spin core crystal
      t.coreMesh.rotation.y = elapsed * (t.disabled ? 0.4 : 1.8);
      if (t.disabled) continue;

      // Check if player climbed onto the top deck right next to the disable console!
      if (horizDist < 9.5 && player.position.y >= t.platformY - 2.5) {
        this.nearbyDisableTower = t;
      }

      // Tower cannot shoot straight down onto its own top platform or exterior climb ramp!
      const onTowerRamp = horizDist < 16 && player.position.y > t.y + 3;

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
        t.impactMat.opacity = 0.88 * fade;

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
    const dist = tower.emitterPos.distanceTo(this._tmpTarget);
    tower.beamMesh.visible = true;
    tower.beamMesh.position.copy(tower.emitterPos);
    tower.beamMesh.lookAt(this._tmpTarget);
    tower.beamMesh.scale.set(radius, radius, dist);
    tower.beamMat.color.setHex(colorHex);
    tower.beamMat.opacity = opacity;
    tower.impactMesh.position.copy(this._tmpTarget);
  }
}
